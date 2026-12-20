# Studio assigns each snapshot a fresh revision. Leave versioning disabled so
# deleting a superseded snapshot actually removes the bytes.
resource "aws_s3_bucket" "workspaces" {
  bucket = "${local.operator}-ws-${substr(sha256(var.account), 0, 12)}"
  lifecycle { prevent_destroy = true }
}

resource "aws_s3_bucket_public_access_block" "workspaces" {
  bucket                  = aws_s3_bucket.workspaces.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "workspaces" {
  bucket = aws_s3_bucket.workspaces.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Only quarantined objects can expire by age. The retirement timer checks
# references for ws/<scope hash>/ revisions, including expired demo heads.
resource "aws_s3_bucket_lifecycle_configuration" "workspaces" {
  bucket = aws_s3_bucket.workspaces.id
  rule {
    id     = "expire-old-workspaces"
    status = "Enabled"
    filter { prefix = "ws/old/" }
    expiration { days = 7 }
  }
}
