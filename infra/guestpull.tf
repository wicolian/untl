# Prospect data on hosted apps (docs/bring-your-data.md). The guest runtime
# asks this function for one source read. It runs the same operator package
# as the studio, but UNTL_ONLY_TASK makes it refuse every other task, and its
# role can only read the connectors key and write its own logs: the runtime
# can never start a build, a retirement or a hands task through it.
locals { guest_pull = "untl-guestpull-v1" }
resource "aws_iam_role" "guest_pull" {
  permissions_boundary = "arn:aws:iam::${var.account}:policy/KoushikBoxUsEast1"
  name                 = local.guest_pull
  assume_role_policy   = aws_iam_role.runtime.assume_role_policy
}
resource "aws_cloudwatch_log_group" "guest_pull" {
  name              = "/aws/lambda/${local.guest_pull}"
  retention_in_days = 7
}
resource "aws_iam_role_policy" "guest_pull" {
  name = "untl-guestpull"
  role = aws_iam_role.guest_pull.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Action = ["ssm:GetParameter"], Effect = "Allow", Resource = "arn:aws:ssm:us-east-1:${var.account}:parameter/untl/connectors-key" },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Effect = "Allow", Resource = "${aws_cloudwatch_log_group.guest_pull.arn}:*" },
    ]
  })
}
resource "aws_lambda_function" "guest_pull" {
  filename                       = var.operator_archive
  source_code_hash               = filebase64sha256(var.operator_archive)
  function_name                  = local.guest_pull
  role                           = aws_iam_role.guest_pull.arn
  handler                        = "index.handler"
  architectures                  = ["arm64"]
  runtime                        = "nodejs22.x"
  timeout                        = 10
  memory_size                    = 512
  reserved_concurrent_executions = 10
  environment { variables = { UNTL_ONLY_TASK = "untl.guestpull.v1" } }
  depends_on = [aws_iam_role_policy.guest_pull]
}
