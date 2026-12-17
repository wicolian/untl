terraform {
  required_version = ">= 1.11"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.75.0" }
  }
  backend "local" {}
}
variable "account" {
  type        = string
  description = "Personal account number, checked by the provider before every AWS operation."
}
variable "emulator" {
  type    = string
  default = null
  validation {
    condition     = var.emulator == null || can(regex("^https://127[.]0[.]0[.]1:[0-9]+$", var.emulator))
    error_message = "Use the loopback-only AWS Emulator endpoint."
  }
}
provider "aws" {
  region                      = "us-east-1"
  allowed_account_ids         = [var.account]
  skip_metadata_api_check     = true
  skip_region_validation      = var.emulator != null
  skip_credentials_validation = var.emulator != null
  default_tags { tags = { Project = "untl", Component = "app-runtime", ManagedBy = "Terraform" } }
  dynamic "endpoints" {
    for_each = var.emulator == null ? [] : [var.emulator]
    content {
      acm              = endpoints.value
      route53          = endpoints.value
      apigatewayv2     = endpoints.value
      apigateway       = endpoints.value
      iam              = endpoints.value
      lambda           = endpoints.value
      dynamodb         = endpoints.value
      cloudwatchlogs   = endpoints.value
      cloudwatchevents = endpoints.value
      sts              = endpoints.value
      ec2              = endpoints.value
    }
  }
}

# Use a separate state per exact domain. No workload role has DNS or TLS authority.
variable "host" {
  type = string
  validation {
    condition     = length(var.host) <= 245 && can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.]){2,}[a-z]{2,}$", var.host)) && (!endswith(var.host, ".untl.fyi") || var.host == "review.untl.fyi") && !strcontains(var.host, ".execute-api.")
    error_message = "Use a dedicated lowercase DNS subdomain. Reserved Untl addresses are unavailable."
  }
}
variable "api_id" {
  type = string
  validation {
    condition     = can(regex("^[a-z0-9]+$", var.api_id))
    error_message = "Use the ID of the Untl HTTP API."
  }
}
variable "zone_id" {
  type        = string
  default     = null
  description = "Authorized Route 53 public zone. Leave unset for external DNS with a prevalidated regional ACM certificate."
}
variable "certificate_arn" {
  type        = string
  default     = null
  description = "External DNS only. ARN of an issued us-east-1 ACM certificate in this account."
  validation {
    condition     = var.zone_id == null ? can(regex("^arn:aws:acm:us-east-1:${var.account}:certificate/[0-9a-f-]+$", var.certificate_arn)) : var.certificate_arn == null
    error_message = "Supply a public zone or a validated ACM certificate, never both."
  }
}
variable "proof" {
  type        = string
  default     = null
  description = "Public TXT value from the approved app. Remove after detaching."
  validation {
    condition     = var.proof == null || (var.zone_id != null && can(regex("^untl-site-v1=[a-f0-9]{64}[.][a-f0-9]{32}$", var.proof)))
    error_message = "Use only the public verification value for this assigned app."
  }
}
locals { managed = var.zone_id != null }
resource "aws_acm_certificate" "site" {
  count             = local.managed ? 1 : 0
  domain_name       = var.host
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}
resource "aws_route53_record" "validation" {
  count           = local.managed ? 1 : 0
  zone_id         = var.zone_id
  name            = one(aws_acm_certificate.site[0].domain_validation_options).resource_record_name
  type            = "CNAME"
  ttl             = 300
  records         = [one(aws_acm_certificate.site[0].domain_validation_options).resource_record_value]
  allow_overwrite = false
}
resource "aws_acm_certificate_validation" "site" {
  count                   = local.managed ? 1 : 0
  certificate_arn         = aws_acm_certificate.site[0].arn
  validation_record_fqdns = [aws_route53_record.validation[0].fqdn]
  timeouts { create = "8m" }
}
resource "aws_apigatewayv2_domain_name" "site" {
  domain_name = var.host
  domain_name_configuration {
    certificate_arn = local.managed ? aws_acm_certificate_validation.site[0].certificate_arn : var.certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}
resource "aws_apigatewayv2_api_mapping" "site" {
  api_id      = var.api_id
  domain_name = aws_apigatewayv2_domain_name.site.domain_name
  stage       = "$default"
}
resource "aws_route53_record" "site" {
  count           = local.managed ? 1 : 0
  zone_id         = var.zone_id
  name            = var.host
  type            = "A"
  allow_overwrite = false
  alias {
    name                   = aws_apigatewayv2_domain_name.site.domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.site.domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
  depends_on = [aws_apigatewayv2_api_mapping.site]
}
resource "aws_route53_record" "proof" {
  count           = var.proof == null ? 0 : 1
  zone_id         = var.zone_id
  name            = "_untl.${var.host}"
  type            = "TXT"
  ttl             = 60
  records         = [var.proof]
  allow_overwrite = false
}
output "cname" { value = aws_apigatewayv2_domain_name.site.domain_name_configuration[0].target_domain_name }
