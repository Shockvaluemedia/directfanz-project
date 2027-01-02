variable "aws_account_id" {
  description = "The directfanz-prod AWS account. The provider refuses any other."
  type        = string
  default     = "776498672997"
}

variable "aws_region" {
  description = "AWS region."
  type        = string
  default     = "us-east-1"
}

variable "project" {
  description = "Short project name used in resource names."
  type        = string
  default     = "directfanz"
}

variable "environment" {
  description = "Environment name used in resource names."
  type        = string
  default     = "prod"
}

# --- Network ---------------------------------------------------------------

variable "vpc_cidr" {
  description = "CIDR block for the DirectFanz VPC."
  type        = string
  default     = "10.40.0.0/16"
}

variable "availability_zones" {
  description = "Two availability zones for the subnets."
  type        = list(string)
  default     = ["us-east-1a", "us-east-1b"]

  validation {
    condition     = length(var.availability_zones) == 2
    error_message = "Give exactly two availability zones."
  }
}

# --- Domain, DNS and TLS ---------------------------------------------------

variable "domain_name" {
  description = "Apex domain. Registration stays at Hostinger. DNS stays in the existing Route 53 zone."
  type        = string
  default     = "directfanz.io"
}

variable "dns_account_id" {
  description = "AWS account that holds the existing directfanz.io public hosted zone."
  type        = string
  default     = "958972795537"
}

variable "dns_hosted_zone_id" {
  description = "ID of the existing public hosted zone for directfanz.io in the management account, for example Z0123456789ABC. Required before plan or apply."
  type        = string

  validation {
    condition     = can(regex("^Z[A-Z0-9]+$", var.dns_hosted_zone_id))
    error_message = "Give the Route 53 hosted zone ID, which starts with Z."
  }
}

variable "dns_role_arn" {
  description = "Role in the management account that Terraform assumes to write records in that one hosted zone. Create it by hand first; see README.md."
  type        = string
  default     = "arn:aws:iam::958972795537:role/directfanz-prod-dns"
}

variable "dns_role_external_id" {
  description = "External ID required by the DNS role trust policy. Leave empty only if the role has no ExternalId condition."
  type        = string
  default     = "directfanz-prod-dns"
}

variable "existing_site_records" {
  description = <<-EOT
    Where the apex and www point today, used until site_on_aws is true. The
    existing zone holds only NS and SOA, so leave this empty. If you later add
    values, leave them in place at cutover: the records are switched in place,
    and setting site_on_aws back to false restores them.
  EOT
  type = map(object({
    type    = string
    ttl     = optional(number, 300)
    records = list(string)
  }))
  default = {}

  validation {
    condition     = alltrue([for k, r in var.existing_site_records : (k == "apex" && r.type == "A") || (k == "www" && contains(["A", "CNAME"], r.type))])
    error_message = "Only \"apex\" (type A) and \"www\" (type A or CNAME) are allowed."
  }
}

variable "enable_https" {
  description = <<-EOT
    Phase switch. false: the load balancer serves plain HTTP on its own AWS address
    for the first test deploy. true: wait for the ACM certificate (the validation
    records must already be in the existing zone), serve HTTPS on 443, redirect
    HTTP to HTTPS.
  EOT
  type        = bool
  default     = false
}

variable "public_access" {
  description = <<-EOT
    Opening switch. false: the load balancer answers 403 to everyone except the
    addresses in allowed_cidrs (and the scheduled calls). true: open to the public.
  EOT
  type        = bool
  default     = false
}

variable "allowed_cidrs" {
  description = "Addresses that may open the site while public_access is false, for example [\"203.0.113.7/32\"]. Empty means nobody."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for c in var.allowed_cidrs : can(cidrhost(c, 0)) && tonumber(try(split("/", c)[1], 0)) >= 16])
    error_message = "Use CIDR blocks of /16 or smaller. To open the site to everyone, set public_access instead."
  }
}

variable "site_on_aws" {
  description = "Cutover switch. true points directfanz.io and www at the load balancer in the existing Route 53 zone."
  type        = bool
  default     = false
}

# --- App task --------------------------------------------------------------

variable "task_cpu" {
  description = "Fargate task CPU units (512 = 0.5 vCPU)."
  type        = number
  default     = 512
}

variable "task_memory" {
  description = "Fargate task memory in MiB."
  type        = number
  default     = 1024
}

variable "desired_count" {
  description = "Running copies of the app. Keep at 1 until socket.io has a Redis adapter."
  type        = number
  default     = 1
}

variable "image_tag" {
  description = "Image tag Terraform puts in the first task definition. The deploy workflow registers newer revisions."
  type        = string
  default     = "bootstrap"
}

variable "app_environment" {
  description = "Extra non-secret environment variables for the app task (for example FROM_EMAIL)."
  type        = map(string)
  default     = {}
}

variable "app_secret_keys" {
  description = <<-EOT
    JSON keys of the app secret in Secrets Manager, each injected as an env var of
    the same name. Every key listed must exist in the secret value (a placeholder is
    fine) or ECS refuses to start the task.
  EOT
  type        = list(string)
  default = [
    "NEXTAUTH_SECRET",
    "JWT_SECRET",
    "ENCRYPTION_KEY",
    "TOKEN_ENCRYPTION_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_PUBLISHABLE_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_CONNECT_WEBHOOK_SECRET",
    "SENDGRID_API_KEY",
    "CRON_SECRET",
    "MARKETING_WEBHOOK_SECRET",
    "SMS_INBOUND_TOKEN",
    "IVS_PLAYBACK_PRIVATE_KEY",
  ]
}

# --- Links to the other Streetlight apps -----------------------------------

variable "see_integration_enabled" {
  description = <<-EOT
    Turn on signed events with Sonic Launchpad and Sonic Rights. Adds
    SEE_EVENT_SIGNING_SECRETS and SEE_RIGHTS_ACCESS_TOKEN to the keys the app
    secret must hold.
  EOT
  type        = bool
  default     = false
}

variable "see_checkout_enabled" {
  description = "Let releases cleared by Sonic Rights be bought. Needs see_integration_enabled."
  type        = bool
  default     = false

  validation {
    condition     = !var.see_checkout_enabled || var.see_integration_enabled
    error_message = "see_checkout_enabled needs see_integration_enabled."
  }
}

variable "see_api_origin" {
  description = "Public https origin of the service that links the apps (SEE_API_ORIGIN), no path."
  type        = string
  default     = ""

  validation {
    condition     = var.see_api_origin == "" ? !var.see_integration_enabled : can(regex("^https://[a-z0-9.-]+$", var.see_api_origin))
    error_message = "An https origin with no path or trailing slash; required when see_integration_enabled is true."
  }
}

variable "log_retention_days" {
  description = "CloudWatch log retention for the app."
  type        = number
  default     = 30
}

# --- Database and cache ----------------------------------------------------

variable "db_instance_class" {
  description = "RDS instance class."
  type        = string
  default     = "db.t4g.micro"
}

variable "db_engine_version" {
  description = "RDS PostgreSQL major version."
  type        = string
  default     = "16"
}

variable "db_allocated_storage" {
  description = "Initial RDS storage in GB."
  type        = number
  default     = 20
}

variable "db_max_allocated_storage" {
  description = "RDS storage autoscaling ceiling in GB."
  type        = number
  default     = 100
}

variable "db_name" {
  description = "Database name."
  type        = string
  default     = "directfanz"
}

variable "db_username" {
  description = "Database master user name. The password is generated and kept by RDS in Secrets Manager."
  type        = string
  default     = "directfanz"
}

variable "db_backup_retention_days" {
  description = "Days of automated RDS backups."
  type        = number
  default     = 7
}

variable "cache_node_type" {
  description = "ElastiCache node type."
  type        = string
  default     = "cache.t4g.micro"
}

# --- Storage ---------------------------------------------------------------

variable "media_bucket_name" {
  description = "Private S3 bucket for music, video and art. Bucket names are global."
  type        = string
  default     = "directfanz-media-776498672997"
}

variable "media_cors_origins" {
  description = "Origins allowed to upload straight to the bucket with signed links."
  type        = list(string)
  default     = ["https://directfanz.io", "https://www.directfanz.io"]
}

# --- Listening parties (Amazon IVS) ----------------------------------------

variable "ivs_playback_key_pair_arn" {
  description = <<-EOT
    ARN of the IVS playback key pair Demetrius imports himself (public half into IVS,
    private half into the app secret as IVS_PLAYBACK_PRIVATE_KEY). Empty until then.
  EOT
  type        = string
  default     = ""
}

# --- Scheduled calls -------------------------------------------------------

variable "enable_schedules" {
  description = "Create the EventBridge schedules that call the cron routes, and the rule that forwards IVS stream start/end events to the app. Turn on once the site answers on HTTPS."
  type        = bool
  default     = false
}

# --- Alerts and budget -----------------------------------------------------

variable "alert_email" {
  description = "Email that receives budget and alarm notices. Required; AWS emails a confirmation link for alarms."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly AWS budget alert threshold for resources tagged Project=directfanz."
  type        = number
  default     = 100
}

# --- Deploys ---------------------------------------------------------------

variable "github_repository" {
  description = "GitHub owner/repo allowed to assume the deploy role."
  type        = string
  default     = "Shockvaluemedia/directfanz-project"
}

variable "github_deploy_environment" {
  description = "GitHub Actions environment whose jobs may assume the deploy role. Give it required reviewers."
  type        = string
  default     = "production"
}

# --- Database tunnel (db-access.tf) ----------------------------------------

variable "db_access_image" {
  description = "Small public image the one-off tunnel task runs. It only needs `sleep`; ECS adds the SSM agent."
  type        = string
  default     = "public.ecr.aws/amazonlinux/amazonlinux:2023-minimal"
}

variable "db_access_max_seconds" {
  description = "Longest a tunnel task may live before it stops itself."
  type        = number
  default     = 14400

  validation {
    condition     = var.db_access_max_seconds >= 300 && var.db_access_max_seconds <= 28800
    error_message = "Between 5 minutes and 8 hours."
  }
}

variable "platform_fee_percent" {
  description = "Platform fee on every checkout, in percent (PLATFORM_FEE_PERCENT)."
  type        = number
  default     = 10

  validation {
    condition     = var.platform_fee_percent >= 0 && var.platform_fee_percent <= 50
    error_message = "Between 0 and 50, the range the app accepts."
  }
}
