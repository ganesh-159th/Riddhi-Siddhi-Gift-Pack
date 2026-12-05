output "web_acl_arn" {
  value       = aws_wafv2_web_acl.cloudfront.arn
  description = "ARN to pass to the CloudFront distribution's web_acl_id"
}

output "web_acl_id" {
  value       = aws_wafv2_web_acl.cloudfront.id
  description = "ID of the WAFv2 web ACL"
}

output "name" {
  value       = aws_wafv2_web_acl.cloudfront.name
  description = "Name of the WAFv2 web ACL"
}

output "metric_prefix" {
  value       = local.metric_prefix
  description = "CloudWatch metric prefix used by the web ACL rules"
}
