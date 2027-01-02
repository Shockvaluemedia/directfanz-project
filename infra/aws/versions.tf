terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }

  # Remote state in S3 with native lock files (Terraform 1.10+). Partial config:
  # copy backend.hcl.example to backend.hcl and run
  #   terraform init -backend-config=backend.hcl
  # The state bucket must exist first; see README.md.
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region

  # Refuse to run against any account but directfanz-prod.
  allowed_account_ids = [var.aws_account_id]

  default_tags {
    tags = local.tags
  }
}

# Route 53 records for directfanz.io live in the management account. This
# provider assumes a role there that can change only that one hosted zone.
# The role is created by hand; see README.md. Route 53 records are not tagged.
provider "aws" {
  alias  = "dns"
  region = var.aws_region

  allowed_account_ids = [var.dns_account_id]

  assume_role {
    role_arn     = var.dns_role_arn
    session_name = "directfanz-terraform-dns"
    external_id  = var.dns_role_external_id != "" ? var.dns_role_external_id : null
  }
}

locals {
  name = "${var.project}-${var.environment}"

  tags = {
    Project     = var.project
    Environment = var.environment
    ManagedBy   = "terraform"
    Repository  = "Shockvaluemedia/directfanz-project"
  }
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
