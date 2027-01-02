# Offline checks: `terraform test` with a mocked AWS provider. No credentials,
# no AWS calls, nothing created.

mock_provider "aws" {
  alias = "dns"

  mock_data "aws_route53_zone" {
    defaults = {
      zone_id      = "Z0123456789ABC"
      name         = "directfanz.io."
      private_zone = false
      name_servers = [
        "ns-1.awsdns-01.com",
        "ns-2.awsdns-02.net",
        "ns-3.awsdns-03.org",
        "ns-4.awsdns-04.co.uk",
      ]
    }
  }
}

mock_provider "aws" {
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = {
      arn = "arn:aws:iam::776498672997:oidc-provider/token.actions.githubusercontent.com"
    }
  }
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
  mock_data "aws_partition" {
    defaults = {
      partition = "aws"
    }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      address = "directfanz-prod-db.example.us-east-1.rds.amazonaws.com"
      port    = 5432
      master_user_secret = [{
        secret_arn    = "arn:aws:secretsmanager:us-east-1:776498672997:secret:rds!db-mock"
        kms_key_id    = "mock"
        secret_status = "active"
      }]
    }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:776498672997:certificate/mock"
      domain_validation_options = [
        {
          domain_name           = "directfanz.io"
          resource_record_name  = "_a.directfanz.io."
          resource_record_type  = "CNAME"
          resource_record_value = "_b.acm-validations.aws."
        },
        {
          domain_name           = "www.directfanz.io"
          resource_record_name  = "_c.www.directfanz.io."
          resource_record_type  = "CNAME"
          resource_record_value = "_d.acm-validations.aws."
        },
      ]
    }
  }
  mock_resource "aws_lb" {
    defaults = {
      arn      = "arn:aws:elasticloadbalancing:us-east-1:776498672997:loadbalancer/app/directfanz-prod-alb/mock"
      dns_name = "directfanz-prod-alb-123.us-east-1.elb.amazonaws.com"
      zone_id  = "Z35SXDOTRQ7X7K"
    }
  }
}

variables {
  alert_email        = "alerts@example.com"
  dns_hosted_zone_id = "Z0123456789ABC"
}

run "phase_1_test_address" {
  command = plan

  assert {
    condition     = length(aws_lb_listener.https) == 0
    error_message = "Phase 1 must not create the HTTPS listener."
  }
  assert {
    condition     = length(aws_route53_record.site) == 0
    error_message = "Phase 1 must not point the domain at AWS."
  }
  assert {
    condition     = length(aws_route53_record.cert_validation) == 2 && aws_route53_record.caa.type == "CAA"
    error_message = "Phase 1 must write certificate validation and CAA records in the existing zone."
  }
  assert {
    condition     = length(aws_cloudwatch_event_rule.cron) == 0 && length(aws_cloudwatch_event_rule.ivs_stream_state) == 0
    error_message = "Schedules stay off until switched on."
  }
  assert {
    condition     = aws_s3_bucket_public_access_block.media.block_public_policy && aws_s3_bucket_public_access_block.media.restrict_public_buckets
    error_message = "Media bucket must block all public access."
  }
  assert {
    condition     = aws_db_instance.main.publicly_accessible == false && aws_db_instance.main.manage_master_user_password
    error_message = "Database must be private with an RDS-managed password."
  }
  assert {
    condition     = aws_ecs_service.app.enable_execute_command != true
    error_message = "No shell access into the app service; use the one-off tunnel task."
  }
  assert {
    condition     = alltrue([for a in jsondecode(aws_iam_role_policy.db_access.policy).Statement[0].Action : startswith(a, "ssmmessages:")])
    error_message = "The tunnel task role may only carry SSM session traffic."
  }
  assert {
    condition     = local.app_env["PLATFORM_FEE_PERCENT"] == "10"
    error_message = "Platform fee must be 10%."
  }
  assert {
    condition     = contains(var.app_secret_keys, "TOKEN_ENCRYPTION_KEY")
    error_message = "The refresh route needs TOKEN_ENCRYPTION_KEY."
  }
}

# Same addresses before and after cutover, so the switch is an update in place.
run "before_cutover" {
  command = plan

  variables {
    existing_site_records = {
      apex = { type = "A", records = ["203.0.113.10"] }
      www  = { type = "CNAME", records = ["current-host.example.net"] }
    }
  }

  assert {
    condition     = toset(keys(aws_route53_record.site)) == toset(["apex", "www"]) && aws_route53_record.site["www"].type == "CNAME" && alltrue([for r in aws_route53_record.site : length(r.alias) == 0])
    error_message = "Until cutover the domain must keep pointing at the current site."
  }
}

run "refuses_a_zone_id_that_is_not_a_zone_id" {
  command = plan

  variables {
    dns_hosted_zone_id = "directfanz.io"
  }

  expect_failures = [var.dns_hosted_zone_id]
}

run "phase_2_https_and_cutover" {
  command = plan

  variables {
    enable_https     = true
    site_on_aws      = true
    enable_schedules = true
    existing_site_records = {
      apex = { type = "A", records = ["203.0.113.10"] }
      www  = { type = "CNAME", records = ["current-host.example.net"] }
    }
  }

  assert {
    condition     = length(aws_lb_listener.https) == 1
    error_message = "Phase 2 must serve HTTPS."
  }
  assert {
    condition     = toset(keys(aws_route53_record.site)) == toset(["apex", "www"]) && alltrue([for r in aws_route53_record.site : r.type == "A" && length(r.alias) == 1 && r.records == null])
    error_message = "Cutover must alias apex and www, whatever they pointed at before."
  }
  assert {
    condition     = length(aws_cloudwatch_event_rule.cron) == 4
    error_message = "All four cron schedules must exist."
  }
  assert {
    condition     = aws_cloudwatch_event_rule.cron["marketing-events"].schedule_expression == "rate(5 minutes)" && aws_cloudwatch_event_rule.cron["party-reminders"].schedule_expression == "rate(10 minutes)" && aws_cloudwatch_event_rule.cron["ticket-refunds"].schedule_expression == "rate(15 minutes)" && aws_cloudwatch_event_rule.cron["account-deletions"].schedule_expression == "rate(1 hour)"
    error_message = "Cron cadence must match the plan."
  }
  assert {
    condition     = jsondecode(aws_cloudwatch_event_rule.ivs_stream_state[0].event_pattern).source == ["aws.ivs"] && jsondecode(aws_cloudwatch_event_rule.ivs_stream_state[0].event_pattern)["detail-type"] == ["IVS Stream State Change"]
    error_message = "IVS stream state changes must be forwarded."
  }
  assert {
    condition     = aws_cloudwatch_event_api_destination.ivs_events[0].invocation_endpoint == "https://directfanz.io/api/webhooks/ivs" && aws_cloudwatch_event_api_destination.ivs_events[0].http_method == "POST"
    error_message = "IVS events must POST to /api/webhooks/ivs."
  }
}

run "closed_by_default" {
  command = plan

  assert {
    condition     = one(aws_budgets_budget.monthly.cost_filter).values == tolist(["user:Project$directfanz"])
    error_message = "The budget must count resources tagged Project=directfanz."
  }
  assert {
    condition     = aws_ecs_task_definition.app.family == "directfanz-prod-template"
    error_message = "The deploy workflow copies settings from this family."
  }
  assert {
    condition     = aws_ecs_task_definition.migrate.family == "directfanz-prod-migrate-template"
    error_message = "The deploy workflow copies the migration settings from this family."
  }
  assert {
    condition     = local.app_env["DB_USERNAME"] == "directfanz_app" && !contains([for s in local.app_secrets : s.name], "DB_USERNAME")
    error_message = "The site must use its own login, not the owner login that RDS rotates."
  }

  assert {
    condition     = aws_lb_listener.http.default_action[0].type == "fixed-response" && aws_lb_listener.http.default_action[0].fixed_response[0].status_code == "403"
    error_message = "The site must refuse visitors until it is opened."
  }
  assert {
    condition     = length(aws_lb_listener_rule.allowed_visitors) == 0 && length(aws_lb_listener_rule.scheduled_calls) == 0
    error_message = "With no allowed addresses, nobody gets in."
  }
  assert {
    condition     = aws_lb_listener_rule.keep_attached.action[0].type == "forward" && [for c in aws_lb_listener_rule.keep_attached.condition : one([for s in c.source_ip : s.values])] == [toset(["192.0.2.1/32"])]
    error_message = "The service needs its target group on the load balancer even while nobody is let in."
  }
  assert {
    condition     = local.app_env["SEE_INTEGRATION_ENABLED"] == "false" && local.app_env["SEE_CHECKOUT_ENABLED"] == "false" && !contains(local.app_secret_keys, "SEE_RIGHTS_ACCESS_TOKEN")
    error_message = "The links to the other apps start switched off."
  }
}

run "private_production" {
  command = plan

  variables {
    enable_https     = true
    site_on_aws      = true
    enable_schedules = true
    allowed_cidrs    = ["203.0.113.1/32", "203.0.113.2/32", "203.0.113.3/32", "203.0.113.4/32", "203.0.113.5/32", "203.0.113.6/32", "203.0.113.7/32"]
  }

  assert {
    condition     = aws_lb_listener.https[0].default_action[0].type == "fixed-response" && aws_lb_listener.http.default_action[0].type == "redirect"
    error_message = "HTTPS must refuse unknown visitors and HTTP must only redirect."
  }
  assert {
    condition     = length(aws_lb_listener_rule.allowed_visitors) == 3 && alltrue([for g in local.allowed_cidr_groups : length(g) <= 3])
    error_message = "Seven addresses need three rules: AWS takes three values per condition."
  }
  assert {
    condition     = length(local.machine_paths) == 5 && alltrue([for p in local.machine_paths : !strcontains(p, "*")])
    error_message = "Scheduled calls: five exact paths, no wildcards."
  }
  assert {
    condition     = length(aws_lb_listener_rule.scheduled_calls) == 2 && alltrue([for g in local.machine_path_groups : length(g) <= 3]) && toset(flatten(local.machine_path_groups)) == toset(local.machine_paths)
    error_message = "Every scheduled path needs a rule, with at most three per condition."
  }
}

run "public" {
  command = plan

  variables {
    enable_https     = true
    site_on_aws      = true
    enable_schedules = true
    public_access    = true
    allowed_cidrs    = ["203.0.113.1/32"]
  }

  assert {
    condition     = aws_lb_listener.https[0].default_action[0].type == "forward" && length(aws_lb_listener_rule.allowed_visitors) == 0 && length(aws_lb_listener_rule.scheduled_calls) == 0
    error_message = "Once public, everyone is forwarded and the private rules go away."
  }
}

run "linked_to_the_other_apps" {
  command = plan

  variables {
    see_integration_enabled = true
    see_checkout_enabled    = true
    see_api_origin          = "https://see-api.example.com"
  }

  assert {
    condition     = contains(local.app_secret_keys, "SEE_EVENT_SIGNING_SECRETS") && contains(local.app_secret_keys, "SEE_RIGHTS_ACCESS_TOKEN") && local.app_env["SEE_API_ORIGIN"] == "https://see-api.example.com"
    error_message = "Linking needs its two secrets and the origin."
  }
}

run "refuses_open_ranges_and_half_links" {
  command = plan

  variables {
    allowed_cidrs        = ["0.0.0.0/0"]
    see_checkout_enabled = true
  }

  expect_failures = [var.allowed_cidrs, var.see_checkout_enabled]
}
