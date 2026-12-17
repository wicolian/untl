# The build sandbox: one Lambda function from a container image (every invocation runs in a
# Firecracker microVM). Its own root and state, so the main stack's deploy is untouched.
# See docs/sandbox.md and the "Build sandbox" section of infra/README.md.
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
variable "image_digest" {
  type        = string
  default     = null
  description = "sha256 digest of the pushed untl-sandbox-v1 image. Leave unset on the first apply, which makes only the repository."
  validation {
    condition     = var.image_digest == null || can(regex("^sha256:[a-f0-9]{64}$", var.image_digest))
    error_message = "Use the image digest, sha256:<64 hex>."
  }
}
variable "memory_mb" {
  type        = number
  default     = 3008
  description = "Lambda memory. CPU grows with it. 3008 MB is the most this account allows until a Lambda memory quota increase."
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
  default_tags { tags = { Project = "untl", Component = "build-sandbox", ManagedBy = "Terraform" } }
  dynamic "endpoints" {
    for_each = var.emulator == null ? [] : [var.emulator]
    content {
      ecr            = endpoints.value
      iam            = endpoints.value
      lambda         = endpoints.value
      cloudwatchlogs = endpoints.value
      sts            = endpoints.value
    }
  }
}

locals {
  name   = "untl-sandbox-v1"
  studio = "untl-studio-v1"
}

resource "aws_ecr_repository" "sandbox" {
  name                 = local.name
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
  encryption_configuration { encryption_type = "AES256" }
}

resource "aws_ecr_lifecycle_policy" "sandbox" {
  repository = aws_ecr_repository.sandbox.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 5 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 5 }
      action       = { type = "expire" }
    }]
  })
}

# Lambda pulls the image with this; nothing else can read the repository.
resource "aws_ecr_repository_policy" "sandbox" {
  repository = aws_ecr_repository.sandbox.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "LambdaPull"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
      Condition = { StringLike = { "aws:sourceArn" = "arn:aws:lambda:us-east-1:${var.account}:function:${local.name}" } }
    }]
  })
}

resource "aws_iam_role" "sandbox" {
  name                 = local.name
  permissions_boundary = "arn:aws:iam::${var.account}:policy/KoushikBoxUsEast1"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Action = "sts:AssumeRole", Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}

resource "aws_cloudwatch_log_group" "sandbox" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 7
}

# CloudWatch logs only: the sandbox reads no table, bucket, secret or other function.
resource "aws_iam_role_policy" "sandbox" {
  name = "untl-sandbox-logs"
  role = aws_iam_role.sandbox.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Effect = "Allow", Resource = "${aws_cloudwatch_log_group.sandbox.arn}:*" }
    ]
  })
}

resource "aws_lambda_function" "sandbox" {
  count                          = var.image_digest == null ? 0 : 1
  function_name                  = local.name
  description                    = "Untl build sandbox: type-check and build one React app per call"
  role                           = aws_iam_role.sandbox.arn
  package_type                   = "Image"
  image_uri                      = "${aws_ecr_repository.sandbox.repository_url}@${var.image_digest}"
  architectures                  = ["arm64"]
  memory_size                    = var.memory_mb
  timeout                        = 60
  reserved_concurrent_executions = 10
  ephemeral_storage { size = 512 }
  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.sandbox.name
  }
  depends_on = [aws_iam_role_policy.sandbox, aws_ecr_repository_policy.sandbox]
}

# Only the hosted Studio role may invoke the sandbox. Its boundary already allows Lambda
# invoke, so this resource policy is enough and the main stack needs no change.
resource "aws_lambda_permission" "studio" {
  count         = var.image_digest == null ? 0 : 1
  statement_id  = "StudioInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.sandbox[0].function_name
  principal     = "arn:aws:iam::${var.account}:role/${local.studio}"
}

output "repository_url" { value = aws_ecr_repository.sandbox.repository_url }
output "function_name" { value = var.image_digest == null ? null : aws_lambda_function.sandbox[0].function_name }
