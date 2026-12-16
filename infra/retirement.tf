# Due jobs carry only an opaque workspace key, deployment ID and deadline.
resource "aws_dynamodb_table" "retirements" {
  name         = "untl-retirements-v1"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "bucket"
  range_key    = "due"
  on_demand_throughput {
    max_read_request_units  = 100
    max_write_request_units = 200
  }
  attribute {
    name = "bucket"
    type = "S"
  }
  attribute {
    name = "due"
    type = "S"
  }
  lifecycle { prevent_destroy = true }
}

resource "aws_cloudwatch_event_rule" "retire" {
  name                = "untl-retire-expired"
  description         = "Retire expired Untl deployments and persist final results even when Studio is idle."
  schedule_expression = "rate(1 minute)"
}
resource "aws_lambda_permission" "retire" {
  statement_id  = "UntlExpiryTimer"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.studio.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.retire.arn
}
resource "aws_cloudwatch_event_target" "retire" {
  rule       = aws_cloudwatch_event_rule.retire.name
  arn        = aws_lambda_function.studio.arn
  target_id  = "UntlStudioCloseout"
  input      = jsonencode({ task = "untl.retire.v1" })
  depends_on = [aws_lambda_permission.retire]
}
