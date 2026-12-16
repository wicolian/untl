# Optional custom origin for guest apps. Never change the apex or www records.
variable "guest_zone_id" {
  type        = string
  default     = null
  description = "ID of the existing public untl.fyi hosted zone. Leave unset for the default AWS hostname."
  validation {
    condition     = var.guest_zone_id == null || can(regex("^Z[A-Z0-9]+$", var.guest_zone_id))
    error_message = "Use the Route 53 hosted zone ID without a path."
  }
}

locals {
  guest_domains = var.guest_zone_id == null ? toset([]) : toset(["run.untl.fyi", "app.untl.fyi", "demo.untl.fyi"])
}

resource "aws_acm_certificate" "guest" {
  for_each          = local.guest_domains
  domain_name       = each.key
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "validation" {
  for_each        = local.guest_domains
  zone_id         = var.guest_zone_id
  name            = one(aws_acm_certificate.guest[each.key].domain_validation_options).resource_record_name
  type            = one(aws_acm_certificate.guest[each.key].domain_validation_options).resource_record_type
  records         = [one(aws_acm_certificate.guest[each.key].domain_validation_options).resource_record_value]
  ttl             = 300
  allow_overwrite = false
}

resource "aws_acm_certificate_validation" "guest" {
  for_each                = local.guest_domains
  certificate_arn         = aws_acm_certificate.guest[each.key].arn
  validation_record_fqdns = [aws_route53_record.validation[each.key].fqdn]
  timeouts { create = "8m" }
}

resource "aws_apigatewayv2_domain_name" "guest" {
  for_each    = local.guest_domains
  domain_name = each.key
  domain_name_configuration {
    certificate_arn = aws_acm_certificate_validation.guest[each.key].certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}

resource "aws_apigatewayv2_api_mapping" "guest" {
  for_each    = local.guest_domains
  api_id      = aws_apigatewayv2_api.guest.id
  domain_name = aws_apigatewayv2_domain_name.guest[each.key].domain_name
  stage       = aws_apigatewayv2_stage.guest.id
}

resource "aws_route53_record" "guest" {
  for_each        = local.guest_domains
  zone_id         = var.guest_zone_id
  name            = each.key
  type            = "A"
  allow_overwrite = false
  alias {
    name                   = aws_apigatewayv2_domain_name.guest[each.key].domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.guest[each.key].domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
  depends_on = [aws_apigatewayv2_api_mapping.guest]
}
output "guest_origin" {
  value = var.guest_zone_id == null ? aws_apigatewayv2_api.guest.api_endpoint : "https://run.untl.fyi"
}
output "studio_origin" {
  value = var.guest_zone_id == null ? null : "https://app.untl.fyi"
}
