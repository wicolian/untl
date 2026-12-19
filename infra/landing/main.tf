# The untl.fyi landing page: one private S3 bucket behind one CloudFront
# distribution. These resources were made by hand before this root existed.
# The import blocks below adopt them as they are, so the first plan must show
# only imports and no changes. Keep this root on its own state, apart from the
# runtime stack in ../, so a landing change can never touch the runtime.
terraform {
  required_version = ">= 1.11"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.75.0" }
  }
  backend "local" {}
}

variable "account" {
  type        = string
  description = "Account number, checked by the provider before every AWS operation. Keep it outside the repository."
}
variable "certificate_arn" {
  type        = string
  description = "ACM certificate in us-east-1 that covers untl.fyi and www.untl.fyi."
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [var.account]
}

locals {
  bucket          = "untl-fyi-8800f53d400d"
  distribution_id = "E2CLSRBXIA3GIC"
  oac_id          = "E3HMU2VXUSRXM"
  # AWS managed cache policy "CachingOptimized".
  caching_optimized = "658327ea-f89d-4fab-a63d-7e88639e58f6"
}

import {
  to = aws_s3_bucket.landing
  id = local.bucket
}
import {
  to = aws_s3_bucket_public_access_block.landing
  id = local.bucket
}
import {
  to = aws_s3_bucket_ownership_controls.landing
  id = local.bucket
}
import {
  to = aws_s3_bucket_server_side_encryption_configuration.landing
  id = local.bucket
}
import {
  to = aws_s3_bucket_policy.landing
  id = local.bucket
}
import {
  to = aws_cloudfront_origin_access_control.landing
  id = local.oac_id
}
import {
  to = aws_cloudfront_distribution.landing
  id = local.distribution_id
}

resource "aws_s3_bucket" "landing" {
  bucket = local.bucket
  lifecycle { prevent_destroy = true }
}

resource "aws_s3_bucket_public_access_block" "landing" {
  bucket                  = aws_s3_bucket.landing.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "landing" {
  bucket = aws_s3_bucket.landing.id
  rule { object_ownership = "BucketOwnerEnforced" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "landing" {
  bucket = aws_s3_bucket.landing.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
    bucket_key_enabled = false
  }
}

resource "aws_cloudfront_origin_access_control" "landing" {
  name                              = "untl-fyi-origin"
  description                       = ""
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Pages are folders with an index.html (/docs/, /docs/concepts/). The bucket is
# private behind origin access control, so a folder path must be mapped to its
# index.html before the request reaches S3, or S3 answers 403.
resource "aws_cloudfront_function" "index" {
  name    = "untl-fyi-index"
  runtime = "cloudfront-js-2.0"
  comment = "Map folder paths to their index.html"
  publish = true
  code    = <<-JS
    function handler(event) {
      var request = event.request;
      var uri = request.uri;
      if (uri.endsWith("/")) {
        request.uri = uri + "index.html";
      } else if (uri.split("/").pop().indexOf(".") === -1) {
        request.uri = uri + "/index.html";
      }
      return request;
    }
  JS
}

resource "aws_cloudfront_distribution" "landing" {
  enabled             = true
  comment             = "untl.fyi project landing page"
  aliases             = ["untl.fyi", "www.untl.fyi"]
  default_root_object = "index.html"
  http_version        = "http2and3"
  is_ipv6_enabled     = true
  price_class         = "PriceClass_All"

  origin {
    origin_id                = "untl-site"
    domain_name              = aws_s3_bucket.landing.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.landing.id
    connection_attempts      = 3
    connection_timeout       = 10
  }

  default_cache_behavior {
    target_origin_id       = "untl-site"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = local.caching_optimized
    compress               = true

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.index.arn
    }
  }

  # A missing key on a private bucket answers 403: show the site's 404 page.
  custom_error_response {
    error_code            = 403
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    acm_certificate_arn      = var.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  lifecycle { prevent_destroy = true }
}

# Only this distribution may read the bucket.
resource "aws_s3_bucket_policy" "landing" {
  bucket = aws_s3_bucket.landing.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "ReadOnlyFromUntlDistribution"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.landing.arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.landing.arn } }
    }]
  })
}

output "distribution_domain" {
  value = aws_cloudfront_distribution.landing.domain_name
}
