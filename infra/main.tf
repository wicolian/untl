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
variable "archive" {
  type        = string
  description = "Absolute path to the packaged runtime, built with npm run package."
}
variable "emulator" {
  type    = string
  default = null
  validation {
    condition     = var.emulator == null || can(regex("^https://127[.]0[.]0[.]1:[0-9]+$", var.emulator))
    error_message = "Use the loopback-only AWS Emulator endpoint."
  }
}
# Sign-in codes on an owner's own subdomain are emailed from this address, on
# the verified SES identity below (for example no-reply@untl.fyi on untl.fyi).
# Empty by default: hosted sign-in then answers that email is not set up.
variable "site_from" {
  type    = string
  default = ""
}
variable "site_email_identity" {
  type    = string
  default = "untl.fyi"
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
      s3               = endpoints.value
      cloudwatchlogs   = endpoints.value
      cloudwatchevents = endpoints.value
      sts              = endpoints.value
      ec2              = endpoints.value
    }
  }
}
locals { name = "untl-runtime-v1" }
resource "aws_dynamodb_table" "apps" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  on_demand_throughput {
    max_read_request_units  = 500
    max_write_request_units = 1000
  }
  hash_key = "id"
  attribute {
    name = "id"
    type = "S"
  }
  ttl {
    attribute_name = "purgeAt"
    enabled        = true
  }
  lifecycle { prevent_destroy = true }
}
resource "aws_iam_role" "runtime" {
  permissions_boundary = "arn:aws:iam::${var.account}:policy/KoushikBoxUsEast1"
  name                 = local.name
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Action = "sts:AssumeRole", Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}
resource "aws_cloudwatch_log_group" "runtime" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 7
}
resource "aws_iam_role_policy" "runtime" {
  name = "untl-app-state"
  role = aws_iam_role.runtime.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Action = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:ConditionCheckItem"], Effect = "Allow", Resource = aws_dynamodb_table.apps.arn },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Effect = "Allow", Resource = "${aws_cloudwatch_log_group.runtime.arn}:*" },
      # End-user sign-in codes on an owner's own subdomain leave by email,
      # only from the one verified sending identity.
      { Action = ["ses:SendEmail"], Effect = "Allow", Resource = "arn:aws:ses:us-east-1:${var.account}:identity/${var.site_email_identity}" },
      # Prospect data: the runtime may start only the guest-pull function (infra/guestpull.tf).
      { Action = ["lambda:InvokeFunction"], Effect = "Allow", Resource = "arn:aws:lambda:us-east-1:${var.account}:function:untl-guestpull-v1" }
    ]
  })
}
resource "aws_lambda_function" "runtime" {
  filename                       = var.archive
  source_code_hash               = filebase64sha256(var.archive)
  function_name                  = local.name
  role                           = aws_iam_role.runtime.arn
  handler                        = "index.handler"
  architectures                  = ["arm64"]
  runtime                        = "nodejs22.x"
  timeout                        = 10
  memory_size                    = 1024
  reserved_concurrent_executions = 100
  environment { variables = {
    UNTL_TABLE           = aws_dynamodb_table.apps.name
    UNTL_SITE_FROM       = var.site_from
    UNTL_STUDIO_FUNCTION = "untl-guestpull-v1"
  } }
  depends_on = [aws_iam_role_policy.runtime]
}
resource "aws_apigatewayv2_api" "guest" {
  name          = local.name
  protocol_type = "HTTP"
  description   = "Untl guest apps only"
}
resource "aws_apigatewayv2_integration" "guest" {
  api_id                 = aws_apigatewayv2_api.guest.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.runtime.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 12000
}
resource "aws_apigatewayv2_route" "guest" {
  api_id    = aws_apigatewayv2_api.guest.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.guest.id}"
}
resource "aws_lambda_permission" "guest" {
  statement_id  = "GuestApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.runtime.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.guest.execution_arn}/*/*"
}
resource "aws_apigatewayv2_stage" "guest" {
  api_id      = aws_apigatewayv2_api.guest.id
  name        = "$default"
  auto_deploy = true
  default_route_settings {
    throttling_burst_limit = 200
    throttling_rate_limit  = 50
  }
  depends_on = [aws_apigatewayv2_route.guest, aws_lambda_permission.guest]
}
output "function_name" { value = aws_lambda_function.runtime.function_name }
