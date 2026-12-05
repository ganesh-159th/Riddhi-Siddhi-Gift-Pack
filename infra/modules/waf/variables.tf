variable "name" {
  type        = string
  description = "Name of the web ACL. Also used as the CloudWatch metric prefix."
  default     = "riddhi-cloudfront-waf"
}

variable "rate_limit" {
  type        = number
  description = "Maximum requests from one IP in a rolling 5-minute window before it is blocked. AWS WAF accepts 100-20,000,000."
  default     = 2000

  validation {
    condition     = var.rate_limit >= 100 && var.rate_limit <= 20000000
    error_message = "rate_limit must be between 100 and 20,000,000 (AWS WAF limits)."
  }
}

variable "tags" {
  type        = map(string)
  description = "Tags applied to the web ACL."
  default     = {}
}
