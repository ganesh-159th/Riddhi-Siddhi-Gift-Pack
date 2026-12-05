# Permissions for the AWS WAF stack (issue #128), kept in its own managed policy
# because the existing CI policies are already close to IAM's size limit.
#
# A CLOUDFRONT-scoped web ACL is created in us-east-1, so WAF log groups (when
# enabled) also live there. CloudFront association itself is covered by the
# existing `cloudfront:*` statement in cicd.tf.

data "aws_iam_policy_document" "terraform_waf" {
  statement {
    sid    = "Wafv2"
    effect = "Allow"
    actions = [
      "wafv2:CreateWebACL", "wafv2:GetWebACL", "wafv2:UpdateWebACL",
      "wafv2:DeleteWebACL", "wafv2:ListWebACLs",
      "wafv2:AssociateWebACL", "wafv2:DisassociateWebACL",
      "wafv2:GetWebACLForResource", "wafv2:ListResourcesForWebACL",
      "wafv2:TagResource", "wafv2:UntagResource", "wafv2:ListTagsForResource",
      "wafv2:PutLoggingConfiguration", "wafv2:GetLoggingConfiguration",
      "wafv2:DeleteLoggingConfiguration",
    ]
    resources = ["*"]
  }

  # WAF logging to CloudWatch Logs (optional; no log group is created today).
  # The group name must start with `aws-waf-logs-`.
  statement {
    sid    = "WafLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup", "logs:DeleteLogGroup",
      "logs:PutRetentionPolicy", "logs:DeleteRetentionPolicy",
      "logs:TagResource", "logs:UntagResource", "logs:ListTagsForResource",
      "logs:PutResourcePolicy", "logs:DescribeResourcePolicies", "logs:DeleteResourcePolicy",
    ]
    resources = ["arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:log-group:aws-waf-logs-*"]
  }

  # DescribeLogGroups is account-level and does not support resource scoping.
  statement {
    sid       = "WafLogsDescribe"
    effect    = "Allow"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "terraform_waf" {
  name   = "${var.terraform_role_name}-waf-policy"
  policy = data.aws_iam_policy_document.terraform_waf.json
  tags   = var.tags
}

resource "aws_iam_role_policy_attachment" "terraform_waf" {
  role       = aws_iam_role.terraform.name
  policy_arn = aws_iam_policy.terraform_waf.arn
}
