variable "operator_archive" {
  type        = string
  description = "Path to the packaged hosted operator. This bundle has no license or private signing material."
}

# Required, never empty: every deploy has to name what the operator must not
# touch. Anything not listed is protected by the operator code only.
variable "protected_domain_names" {
  type        = list(string)
  description = "API Gateway custom domain names in this account that the hosted operator must never change, tag or delete. Set them in a local tfvars file outside the repository."
  validation {
    condition     = length(var.protected_domain_names) > 0 && alltrue([for name in var.protected_domain_names : can(regex("^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$", name))])
    error_message = "List at least one exact lowercase domain name (no wildcards) for protected_domain_names."
  }
}

variable "protected_certificate_arns" {
  type        = list(string)
  description = "ACM certificate ARNs in this account that the hosted operator must never tag, untag or delete. Set them in a local tfvars file outside the repository."
  validation {
    condition     = length(var.protected_certificate_arns) > 0 && alltrue([for arn in var.protected_certificate_arns : can(regex("^arn:aws:acm:us-east-1:[0-9]{12}:certificate/[0-9a-f-]+$", arn))])
    error_message = "List at least one us-east-1 ACM certificate ARN for protected_certificate_arns."
  }
}

locals {
  operator = "untl-studio-v1"
  sandbox  = "untl-sandbox-v1"
  vision   = "untl-vision-v1"
  # API Gateway authorizes TagResource and UntagResource on
  # /tags/<URL-encoded resource ARN>. Both hex cases are listed, because IAM
  # matches the resource ARN case-sensitively.
  protected_domain_arns = [for name in var.protected_domain_names : "arn:aws:apigateway:us-east-1::/domainnames/${name}"]
  protected_domain_resources = distinct(flatten([for i, name in var.protected_domain_names : [
    "arn:aws:apigateway:us-east-1::/domainnames/${name}",
    "arn:aws:apigateway:us-east-1::/domainnames/${name}/*",
    "arn:aws:apigateway:us-east-1::/tags/${urlencode(local.protected_domain_arns[i])}",
    "arn:aws:apigateway:us-east-1::/tags/${lower(urlencode(local.protected_domain_arns[i]))}",
  ]]))
}

resource "aws_dynamodb_table" "studio" {
  on_demand_throughput {
    max_read_request_units  = 1000
    max_write_request_units = 2000
  }
  name         = local.operator
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"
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

resource "aws_iam_role" "studio" {
  permissions_boundary = "arn:aws:iam::${var.account}:policy/KoushikBoxUsEast1"
  name                 = local.operator
  assume_role_policy   = aws_iam_role.runtime.assume_role_policy
}
resource "aws_cloudwatch_log_group" "studio" {
  name              = "/aws/lambda/${local.operator}"
  retention_in_days = 7
}
resource "aws_iam_role_policy" "studio" {
  name = "untl-studio-state"
  role = aws_iam_role.studio.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      { Action = ["lambda:InvokeFunction"], Effect = "Allow", Resource = "arn:aws:lambda:us-east-1:${var.account}:function:${local.operator}" },
      { Action = ["ssm:GetParameter"], Effect = "Allow", Resource = "arn:aws:ssm:us-east-1:${var.account}:parameter/untl/github-app" },
      { Action = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:ConditionCheckItem"], Effect = "Allow", Resource = aws_dynamodb_table.studio.arn },
      { Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Effect = "Allow", Resource = "${aws_s3_bucket.workspaces.arn}/ws/*" },
      { Action = ["dynamodb:Query", "dynamodb:PutItem", "dynamodb:DeleteItem"], Effect = "Allow", Resource = aws_dynamodb_table.retirements.arn },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Effect = "Allow", Resource = "${aws_cloudwatch_log_group.studio.arn}:*" },
      { Action = ["lambda:InvokeFunction"], Effect = "Allow", Resource = aws_lambda_function.runtime.arn },
      # App builds call the build sandbox (infra/sandbox). The background build job uses the self-invoke above.
      { Action = ["lambda:InvokeFunction"], Effect = "Allow", Resource = "arn:aws:lambda:us-east-1:${var.account}:function:${local.sandbox}" },
      # The visual review renders the built preview in its own image (infra/vision).
      { Action = ["lambda:InvokeFunction"], Effect = "Allow", Resource = "arn:aws:lambda:us-east-1:${var.account}:function:${local.vision}" },
      { Action = ["ssm:GetParameter"], Effect = "Allow", Resource = ["arn:aws:ssm:us-east-1:${var.account}:parameter/untl/nexus-key", "arn:aws:ssm:us-east-1:${var.account}:parameter/untl/voice-key"] },
      # Seals workspace connection secrets (Postgres, HTTP APIs, Jira). A SecureString made outside Terraform, like the keys above.
      { Action = ["ssm:GetParameter"], Effect = "Allow", Resource = "arn:aws:ssm:us-east-1:${var.account}:parameter/untl/connectors-key" },
      # Member invite emails, from the one verified sending identity.
      { Action = ["ses:SendEmail"], Effect = "Allow", Resource = "arn:aws:ses:us-east-1:${var.account}:identity/${var.site_email_identity}" },
      # An owner's own subdomain: one DNS-validated certificate per host.
      # Everything this flow creates carries the tag untl:site=<host>, and it
      # may delete only what carries that tag. RequestCertificate has no
      # resource-level permission; ACM authorizes the tags on a request as
      # AddTagsToCertificate too, so that action is allowed with the same tag
      # only, on certificates in this account and region. IAM cannot limit it
      # to new certificates: see "Residual risk" in infra/README.md.
      { Action = ["acm:RequestCertificate"], Effect = "Allow", Resource = "*", Condition = {
        Null                        = { "aws:RequestTag/untl:site" = "false" }
        "ForAllValues:StringEquals" = { "aws:TagKeys" = ["untl:site"] }
        StringEquals                = { "acm:ValidationMethod" = "DNS" }
      } },
      { Action = ["acm:AddTagsToCertificate"], Effect = "Allow", Resource = "arn:aws:acm:us-east-1:${var.account}:certificate/*", Condition = {
        Null                        = { "aws:RequestTag/untl:site" = "false" }
        "ForAllValues:StringEquals" = { "aws:TagKeys" = ["untl:site"] }
      } },
      { Action = ["acm:DescribeCertificate"], Effect = "Allow", Resource = "arn:aws:acm:us-east-1:${var.account}:certificate/*" },
      { Action = ["acm:DeleteCertificate"], Effect = "Allow", Resource = "arn:aws:acm:us-east-1:${var.account}:certificate/*", Condition = {
        Null = { "aws:ResourceTag/untl:site" = "false" }
      } },
      # The host's API Gateway custom domain and its mapping onto this API.
      # API Gateway v2 uses the apigateway HTTP-verb actions on path ARNs. An
      # API mapping inherits its domain's tags for these conditions.
      # CreateDomainName is authorized as POST and PUT (PUT covers its tags).
      # Tagging an existing domain (TagResource) also needs PATCH, which this
      # role never has, so it cannot tag and then delete another domain.
      { Action = ["apigateway:GET"], Effect = "Allow", Resource = [
        "arn:aws:apigateway:us-east-1::/domainnames",
        "arn:aws:apigateway:us-east-1::/domainnames/*",
        "arn:aws:apigateway:us-east-1::/domainnames/*/apimappings",
        "arn:aws:apigateway:us-east-1::/domainnames/*/apimappings/*",
      ] },
      { Action = ["apigateway:POST", "apigateway:PUT"], Effect = "Allow", Resource = [
        "arn:aws:apigateway:us-east-1::/domainnames",
        "arn:aws:apigateway:us-east-1::/tags/*",
        ], Condition = {
        Null                        = { "aws:RequestTag/untl:site" = "false" }
        "ForAllValues:StringEquals" = { "aws:TagKeys" = ["untl:site"] }
      } },
      { Action = ["apigateway:POST", "apigateway:DELETE"], Effect = "Allow", Resource = [
        "arn:aws:apigateway:us-east-1::/domainnames/*/apimappings",
        "arn:aws:apigateway:us-east-1::/domainnames/*/apimappings/*",
        ], Condition = {
        Null = { "aws:ResourceTag/untl:site" = "false" }
      } },
      { Action = ["apigateway:DELETE"], Effect = "Allow", Resource = "arn:aws:apigateway:us-east-1::/domainnames/*", Condition = {
        Null = { "aws:ResourceTag/untl:site" = "false" }
      } },
      # Never Untl's own names (app, run, demo), whatever a request says.
      { Action = ["apigateway:POST", "apigateway:DELETE", "apigateway:PATCH", "apigateway:PUT"], Effect = "Deny", Resource = [
        "arn:aws:apigateway:us-east-1::/domainnames/untl.fyi",
        "arn:aws:apigateway:us-east-1::/domainnames/*.untl.fyi",
        "arn:aws:apigateway:us-east-1::/domainnames/untl.fyi/*",
        "arn:aws:apigateway:us-east-1::/domainnames/*.untl.fyi/*",
      ] }
      ],
      # Never Untl's own certificates (app, run, demo), whatever tag they get.
      length(aws_acm_certificate.guest) == 0 ? [] : [
        { Action = ["acm:AddTagsToCertificate", "acm:DeleteCertificate"], Effect = "Deny", Resource = [for cert in aws_acm_certificate.guest : cert.arn] }
      ],
      # Other projects' domains and certificates in this account, listed in a
      # local tfvars file: never changed, tagged or deleted, whatever tag they get.
      [
        { Action = ["apigateway:POST", "apigateway:PUT", "apigateway:PATCH", "apigateway:DELETE"], Effect = "Deny", Resource = local.protected_domain_resources },
        { Action = ["acm:AddTagsToCertificate", "acm:DeleteCertificate", "acm:RemoveTagsFromCertificate"], Effect = "Deny", Resource = var.protected_certificate_arns },
    ])
  })
}
resource "aws_lambda_function" "studio" {
  filename                       = var.operator_archive
  source_code_hash               = filebase64sha256(var.operator_archive)
  function_name                  = local.operator
  role                           = aws_iam_role.studio.arn
  handler                        = "index.handler"
  architectures                  = ["arm64"]
  runtime                        = "nodejs22.x"
  timeout                        = 240 # Background app builds. A web request still ends at 30 s.
  memory_size                    = 1024
  reserved_concurrent_executions = 20
  environment {
    variables = {
      UNTL_WORKSPACES       = aws_dynamodb_table.studio.name
      UNTL_WORKSPACE_BUCKET = aws_s3_bucket.workspaces.id
      UNTL_RETIREMENTS      = aws_dynamodb_table.retirements.name
      UNTL_GUEST_ORIGIN     = var.guest_zone_id == null ? aws_apigatewayv2_api.guest.api_endpoint : "https://run.untl.fyi"
      UNTL_NEXUS_ACCOUNTS   = "1"
      # Raised caps while judges use the hosted demo (until 20 Jan 2027); the spend ceiling still holds.
      UNTL_DAILY_NEXUS_CALLS   = "1500"
      UNTL_ACCOUNT_NEXUS_CALLS = "200"
      UNTL_SANDBOX_FUNCTION    = local.sandbox
      # Hosted builds render the preview in untl-vision-v1 for the visual review.
      UNTL_VISION_FUNCTION = local.vision
      # The deployed sandbox image carries three.js (sandbox/deploy.sh); the builder offers 3D only when this lists it.
      UNTL_SANDBOX_KIT = "three"
      # Custom site domains map their host onto this API and its default stage.
      UNTL_API_ID = aws_apigatewayv2_api.guest.id
      # New workspaces start with the map as the store (docs/design/map-store.md).
      UNTL_SHARED_OBJECTS = "on"
      # Member invites leave from the same verified sender as sign-in codes.
      UNTL_SITE_FROM = var.site_from
    }
  }
  depends_on = [
    aws_iam_role_policy.studio,
    aws_s3_bucket_public_access_block.workspaces,
    aws_s3_bucket_server_side_encryption_configuration.workspaces,
    aws_s3_bucket_lifecycle_configuration.workspaces,
  ]
}
resource "aws_apigatewayv2_integration" "studio" {
  api_id                 = aws_apigatewayv2_api.guest.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.studio.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 30000
}
resource "aws_lambda_permission" "studio" {
  statement_id  = "StudioApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.studio.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.guest.execution_arn}/*/*"
}
resource "aws_apigatewayv2_route" "share" {
  api_id    = aws_apigatewayv2_api.guest.id
  route_key = "ANY /api/share/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.guest.id}"
}
# End-user sign-in on a connected host runs on the guest runtime, never on
# the studio handler. Unknown hosts are refused there regardless.
resource "aws_apigatewayv2_route" "site" {
  api_id    = aws_apigatewayv2_api.guest.id
  route_key = "ANY /api/site/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.guest.id}"
}
resource "aws_apigatewayv2_route" "studio" {
  api_id     = aws_apigatewayv2_api.guest.id
  route_key  = "ANY /api/{proxy+}"
  target     = "integrations/${aws_apigatewayv2_integration.studio.id}"
  depends_on = [aws_lambda_permission.studio, aws_apigatewayv2_route.share]
}
