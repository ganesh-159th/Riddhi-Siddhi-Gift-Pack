variable "function_name" {
  type        = string
  description = "Name of the Lambda function (also used for the role, API and API key)."
  default     = "riddhi-save-products"
}

variable "lambda_source_dir" {
  type        = string
  description = "Directory containing the bundled Lambda (index.cjs). Produced by `npm run build:lambda`."
}

variable "lambda_zip_path" {
  type        = string
  description = "Where Terraform writes the deployment zip. Defaults to <root>/.build/save-products.zip."
  default     = ""
}

variable "secret_parameter_prefix" {
  type        = string
  description = "SSM path prefix the handler reads secrets from (SSM_PREFIX)."
  default     = "/riddhi/prod"
}

variable "secret_parameter_arns" {
  type        = list(string)
  description = "SSM parameter ARNs the Lambda may read."
}

variable "s3_bucket_arn" {
  type        = string
  description = "Site bucket ARN, for the orphan-cleanup S3 permissions."
}

variable "enquiries_bucket_arn" {
  type        = string
  description = "Private enquiries bucket ARN, for contact-form submission writes."
}

variable "orphan_grace_minutes" {
  type        = number
  description = "Grace window before an unreferenced product image may be deleted."
  default     = 30
}

variable "stage_name" {
  type        = string
  description = "API Gateway stage name."
  default     = "prod"
}

variable "log_retention_days" {
  type        = number
  description = "CloudWatch log retention. Keeps spend bounded."
  default     = 30
}

variable "enable_access_logging" {
  type        = bool
  description = "Write API Gateway access logs (request IDs, status, latency) to CloudWatch Logs."
  default     = true
}

variable "manage_apigateway_account_settings" {
  type        = bool
  description = "Create the regional API Gateway CloudWatch role and set it as the account default. Disable if another stack owns that account-wide setting."
  default     = true
}

variable "memory_size" {
  type        = number
  description = "Lambda memory (MB). 512 keeps a publish well under a second."
  default     = 512
}

variable "timeout_seconds" {
  type        = number
  description = "Lambda timeout (GitHub writes + orphan sweep). Kept under API Gateway REST's hard 29-second integration limit."
  default     = 25
}

variable "reserved_concurrency" {
  type        = number
  description = "Reserved concurrency caps both abuse and cost. Set to -1 for unreserved."
  default     = 5
}

variable "rate_limit" {
  type        = number
  description = "Sustained requests/second allowed on admin routes."
  default     = 5
}

variable "burst_limit" {
  type        = number
  description = "Burst requests/second allowed on admin routes."
  default     = 10
}

variable "public_rate_limit" {
  type        = number
  description = "Sustained requests/second allowed on the public contact endpoint."
  default     = 5
}

variable "public_burst_limit" {
  type        = number
  description = "Burst requests/second allowed on the public contact endpoint."
  default     = 10
}

variable "tags" {
  type        = map(string)
  description = "Tags applied to every resource."
  default     = {}
}


variable "admin_allowed_origin" {
  type        = string
  description = "Allowed browser origin for admin CORS responses."
  default     = "https://dd4hzdnwrj3px.cloudfront.net"
}

variable "allowed_origins" {
  type        = string
  description = "Comma-separated browser origins enforced by the Lambda. Empty keeps the built-in defaults."
  default     = ""
}
