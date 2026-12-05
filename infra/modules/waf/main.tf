# AWS WAF for CloudFront (issue #128).
#
# A CLOUDFRONT-scoped WAFv2 web ACL only exists in us-east-1, so the caller maps
# the `aws.us_east_1` provider alias into this module. The web ACL is attached to
# the distribution by the static-site module via `web_acl_id`.
#
# Cost: AWS WAF has no standalone free tier. On the CloudFront flat-rate Free
# plan the web ACL, rules and inspected requests are included at $0/month (up to
# 1M requests / 100 GB); on pay-as-you-go it is about $5/WebACL + $1/rule/month
# plus $0.60/million requests. Keep the rule count at 5 or fewer so it fits the
# Free plan's 5-rule allowance.
#
# Shield Standard DDoS protection is automatic and free on every CloudFront
# distribution. This module deliberately does NOT enable Shield Advanced (about
# $3,000/month).
#
# No WAF logging is configured on purpose: CloudWatch Logs storage is the one
# line item that grows without bound. Add an `aws_wafv2_web_acl_logging_configuration`
# later if request-level forensics are needed.

locals {
  metric_prefix = var.name
}

resource "aws_wafv2_web_acl" "cloudfront" {
  provider = aws.us_east_1

  name        = var.name
  description = "Rate limiting and common-rule protection for the public site (issue #128)"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  # Cheap, non-premium AWS Managed Rule Groups first. They carry no premium
  # per-request fee and are included in the CloudFront Free plan.
  rule {
    name     = "aws-ip-reputation"
    priority = 1

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesAmazonIpReputationList"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_prefix}-ip-reputation"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "aws-common"
    priority = 2

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesCommonRuleSet"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_prefix}-common"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "aws-known-bad-inputs"
    priority = 3

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_prefix}-known-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  # Rate-based rule: block a single IP that exceeds the limit within the rolling
  # 5-minute window. The default (2,000) is generous for a brochure site.
  rule {
    name     = "rate-limit-per-ip"
    priority = 4

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = var.rate_limit
        aggregate_key_type = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.metric_prefix}-rate-limit"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${local.metric_prefix}-web-acl"
    sampled_requests_enabled   = true
  }

  tags = var.tags
}
