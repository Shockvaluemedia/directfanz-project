# DNS for directfanz.io stays in the existing public Route 53 zone in the
# Organization management account (958972795537). Registration stays at
# Hostinger, and the name servers stay as they are. This stack does not create
# a zone. It writes only the records the site needs, through a role in that
# account that can change this one zone. See README.md.

data "aws_route53_zone" "main" {
  provider = aws.dns
  zone_id  = var.dns_hosted_zone_id
}

locals {
  dns_zone_id = data.aws_route53_zone.main.zone_id
}

# --- Certificate -----------------------------------------------------------
# The certificate lives in directfanz-prod. Validation records go in the
# existing zone, which the public internet already uses, so ACM can see them
# as soon as they are written.

resource "aws_acm_certificate" "site" {
  domain_name               = var.domain_name
  subject_alternative_names = ["www.${var.domain_name}"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true

    precondition {
      condition     = trimsuffix(data.aws_route53_zone.main.name, ".") == var.domain_name
      error_message = "dns_hosted_zone_id must be the existing public zone for domain_name."
    }

    precondition {
      condition     = data.aws_route53_zone.main.private_zone != true
      error_message = "dns_hosted_zone_id must be a public hosted zone."
    }
  }
}

locals {
  cert_domains = [var.domain_name, "www.${var.domain_name}"]
  cert_dvo     = { for o in aws_acm_certificate.site.domain_validation_options : o.domain_name => o }
}

resource "aws_route53_record" "cert_validation" {
  provider = aws.dns
  # Keys are known at plan time; values come from ACM.
  for_each = toset(local.cert_domains)

  zone_id         = local.dns_zone_id
  name            = local.cert_dvo[each.key].resource_record_name
  type            = local.cert_dvo[each.key].resource_record_type
  ttl             = 300
  records         = [local.cert_dvo[each.key].resource_record_value]
  allow_overwrite = true
}

# Only waited on in phase 2, so phase 1 never blocks on DNS.
resource "aws_acm_certificate_validation" "site" {
  count = var.enable_https ? 1 : 0

  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

# --- The site's own addresses ----------------------------------------------

# One record each for the apex and www, before and after cutover. Both stay at
# the same Terraform address, so the switch changes them in place and the
# provider swaps old for new in one Route 53 transaction. Separate resources
# would race: the new record can't be created while the old one still exists.
# The load balancer is IPv4 only, so there are no AAAA records.
# Until site_on_aws is true, nothing is written unless existing_site_records
# names the apex or www. The zone holds only NS and SOA today, so leave that
# map empty.
locals {
  site_record_names = { apex = var.domain_name, www = "www.${var.domain_name}" }
}

resource "aws_route53_record" "site" {
  provider = aws.dns
  for_each = var.site_on_aws ? local.site_record_names : { for k, v in local.site_record_names : k => v if contains(keys(var.existing_site_records), k) }

  zone_id = local.dns_zone_id
  name    = each.value
  type    = var.site_on_aws ? "A" : var.existing_site_records[each.key].type
  ttl     = var.site_on_aws ? null : var.existing_site_records[each.key].ttl
  records = var.site_on_aws ? null : var.existing_site_records[each.key].records

  dynamic "alias" {
    for_each = var.site_on_aws ? [1] : []
    content {
      name                   = aws_lb.main.dns_name
      zone_id                = aws_lb.main.zone_id
      evaluate_target_health = true
    }
  }
}

# CAA: only Amazon may issue certificates for the domain.
resource "aws_route53_record" "caa" {
  provider = aws.dns
  zone_id  = local.dns_zone_id
  name     = var.domain_name
  type     = "CAA"
  ttl      = 3600
  records = [
    "0 issue \"amazon.com\"",
    "0 issue \"amazontrust.com\"",
    "0 issue \"awstrust.com\"",
    "0 issue \"amazonaws.com\"",
  ]
}
