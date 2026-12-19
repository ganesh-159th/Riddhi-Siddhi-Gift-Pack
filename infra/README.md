# Terraform infrastructure (issue #38)

This directory is Terraform IaC for the production AWS stack in account
`352329341119` (`ap-south-1`): a private S3 bucket behind a CloudFront
distribution (OAC), the two CloudFront Functions (index rewrite +
`Permissions-Policy`), the security headers, the AWS WAF web ACL (issue #128), the
GitHub OIDC deploy role, the cost guardrails (SNS + AWS Budget), and the Lambda +
API Gateway that serve every `/api/*` route. It is the **source of truth for
production**, including the contact API. `provision/cloudformation/site.yaml` is a legacy reference of
the original hand-built resources: there is no active `riddhi-site` stack, and
that template has no API Gateway.

> **CloudFormation vs Terraform.** Do not run both against the same resources.
> Production is Terraform-managed — do not apply the legacy template to the
> live account. On a fresh account that still has a `riddhi-site` stack, delete
> it first (its resources are `DeletionPolicy: Retain`, so nothing is deleted),
> then run `scripts/import-live.sh`. See "Adopting the existing live resources".

## Layout

```
infra/
├── bootstrap/          # one-time: state backend (S3 + DynamoDB) AND the
│                       #   scoped OIDC role GitHub Actions uses for Terraform
├── modules/
│   ├── static-site/    # S3 + CloudFront + OAC + Functions + header policies
│   ├── waf/            # us-east-1 CLOUDFRONT WAFv2 web ACL (rate + common rules)
│   ├── log-storage/    # private S3 bucket for CloudFront + S3 access logs
│   ├── backup/         # versioning companion + scheduled products.json/image backups
│   ├── observability/  # SNS alerts, CloudWatch dashboard, alarms, Synthetics
│   ├── github-oidc/    # OIDC provider, cicd role, inline deploy policy
│   ├── cost-guardrails/# SNS topic/subscription + monthly spend budget
│   ├── backend-secrets/# SSM parameters read by the save-products Lambda
│   ├── enquiries-storage/# private bucket for contact form submissions
│   └── save-products-api/# Lambda + API Gateway for every /api/* route
├── environments/
│   └── prod/           # the environment root that wires the modules together
└── scripts/
    ├── import-live.sh  # adopt the existing hand-built resources into state
    └── set-secrets.sh  # write GITHUB_TOKEN / JWT_SECRET into SSM
```

The GitHub Actions workflow `.github/workflows/terraform.yml` runs `plan` on
pull requests and `apply` on `main` (behind a manual approval) against the
`environments/prod` root. See "Automating plan/apply in GitHub Actions".

Modules are kept **in this repo** (not a separate module repository) until a
second consumer appears — local modules are versioned with the app and need no
registry. Terragrunt is deliberately not added: with one environment the thin
`environments/prod` root is enough, and Terragrunt would only duplicate it.

## Prerequisites

- `terraform >= 1.5` (install: `brew install terraform`)
- `aws` CLI v2 with credentials for the site account
- A region: the live stack is `ap-south-1`

## Provision a fresh stack (one command)

```bash
# 1. State backend + Terraform CI role (once, no remote backend yet)
cd infra/bootstrap
terraform init
terraform apply            # -> state_bucket, lock_table, terraform_role_arn

# 2. Environment
cd ../environments/prod
cp backend.hcl.example backend.hcl   # point it at the bootstrap outputs
cp terraform.tfvars.example terraform.tfvars  # set alert_email (+ cdn_domain)
terraform init -backend-config=backend.hcl
terraform plan            #   review
terraform apply            # everything: bucket, CloudFront, OIDC, budget
```

After `apply`, the outputs are the GitHub Settings values to set:
`S3_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID`, `SITE_URL` (from
`distribution_domain`), `AWS_ROLE_ARN`. Then deploy with the existing
`.github/workflows/deploy.yml`.

> If you already have a CloudFront distribution for this site, the custom
> `cdn_domain` parameter **must** equal the distribution domain — S3 CORS
> references it back, so the browser photo uploads break otherwise.

## AWS admin API backend (issue #130)

All `/api/*` routes — login, history, rollback, presign, process-image, publish,
contact (`submit-enquiry`) and CSP reports — run on one Lambda behind API Gateway.
The handlers live in `lambda/handlers/`, shared validation in `shared/`, and the
API Gateway contract in `infra/modules/save-products-api`. Admin routes require the
API key and a signed admin session; the public contact route is throttled at the
method level and by client IP inside the handler.

```bash
# 1. Bundle the Lambda (Terraform zips dist-lambda/save-products)
npm run build:lambda

# 2. Apply the stack
cd infra/environments/prod
terraform init -backend-config=backend.hcl
terraform apply

# 3. Create/rotate the credentials. The script creates the SecureString
#    parameters if they do not exist; they are not Terraform-managed, so their
#    values never enter state.
#    GITHUB_TOKEN must be a fine-grained PAT scoped to this repo only with
#    Contents: Read and write, and a short expiry (<= 90 days). Rotate it on a
#    schedule before it expires (issue #136).
#    (Still in infra/environments/prod, so the script is ../../scripts/.)
GITHUB_TOKEN=github_pat_... JWT_SECRET=... ADMIN_TOKEN=... ../../scripts/set-secrets.sh

# 4. Wire the frontend (GitHub repo settings)
#    Variable AWS_API_URL = terraform output -raw aws_api_url
```

Set `admin_api_origin` and `public_api_origin` in `terraform.tfvars` to the origin
part of `terraform output -raw aws_api_url` (drop the `/prod` stage path). The
static-site module pins the admin and public CSPs to that origin; the admin CSP
also allows the site bucket's S3 host. The legacy CloudFormation template's
`AdminApiOrigin` parameter is not used in production. Update these if the API
address or site bucket changes. Site origins (CloudFront/custom domain and
localhost) are passed to the Lambda's `ADMIN_ALLOWED_ORIGINS` from
`local.api_allowed_origins`, so re-run `terraform apply` after changing
`cdn_domain`, `custom_domain` or `admin_allowed_origin`; otherwise browser calls
from a new origin are rejected. CI derives both CSP variables from the
`AWS_API_URL` repository variable, so that variable must stay set.

To prove the deployed contact API is live (the state-backed output is the same
value CI passes to the frontend):

```bash
API=$(terraform -chdir=infra/environments/prod output -raw aws_api_url)
curl -i -X OPTIONS "$API/api/submit-enquiry"                       # 200 + CORS headers
curl -i -X POST "$API/api/submit-enquiry" -H 'Content-Type: application/json' \
  -d '{"name":"Spam Bot","phone":"+919999999999","tf_fill_ms":5000,"message":"buy now crypto"}'
# 400 — content filter
curl -i -X POST "$API/api/submit-enquiry" -H 'Content-Type: application/json' \
  -d '{"name":"Launch Check","phone":"+919999999999","tf_fill_ms":5000,"message":"Please send a quote."}'
# 200 + a new enquiries/<YYYY-MM-DD>/<uuid>.json object in the enquiries bucket
```

Browser requests carrying an `Origin` outside `ADMIN_ALLOWED_ORIGINS` receive 403;
the curl examples above have no `Origin`, so they remain valid server-side checks.

Verified live on 2026-11-29: `OPTIONS` 200 with CORS headers, spam POST 400,
honeypot POST 200 (`honeypot: true`), valid POST 200 and the matching S3 object
under `enquiries/2026-11-29/`. The test object was removed after verification.

For a browser-level proof, run the opt-in CloudFront smoke (mocked API, no credentials):

```bash
ADMIN_API_ORIGIN=https://<api-id>.execute-api.ap-south-1.amazonaws.com \
  npm run test:csp:cloudfront
```

`npm run build:lambda` keeps `sharp` external and copies the Linux native binaries from the
optional `@img/sharp-*-linux-x64` packages into the zip, because Lambda cannot run esbuild's
bundled darwin binaries. Run the build on the Ubuntu CI image.

The deploy workflow passes `VITE_AWS_API_URL` into the build and fails when
`AWS_API_URL` is missing or malformed. No API key is exposed to the browser:
admin access is enforced by the signed session inside the Lambda. Contact
submissions are stored under `enquiries/` in `module.enquiries_storage` (a private bucket
with no CloudFront origin); existing Netlify Forms exports can be imported with
`ENQUIRIES_BUCKET=<bucket> npm run import:enquiries -- <export.csv>`.

Cost: Lambda and CloudWatch stay in the free tier at publish volumes. API
Gateway REST is free for the first 1M calls/month for 12 months, then $3.50/M.
Stage method throttling (5 req/s, 10 burst) is free and independent of WAF; the
public site's WAF is on CloudFront (see "AWS WAF, rate limiting and DDoS"). SSM
standard parameters are free. The observability stack (dashboards, alarms, log delivery)
also stays in the free tier; only the optional synthetic canary is billed
(~USD 0.9/month on the default hourly schedule). Deliberate choices that keep the bill at ~$0: no VPC (a NAT
Gateway is ~$32/month), no provisioned concurrency, and a 30-day log retention.

## Centralised logging, monitoring and alerting (issue #39)

`module.observability` wires the whole production stack into CloudWatch:

| Layer | What is captured | Where to look |
| --- | --- | --- |
| CloudFront | Standard access logs (v2) | S3 `s3://<logs_bucket>/cloudfront/` |
| S3 | Server access logs | S3 `s3://<logs_bucket>/s3-access/` |
| API Gateway | JSON access logs (request id, status, latency, API key id) | `/aws/apigateway/riddhi-save-products-access` |
| Lambda | Structured JSON (request id + API request id + cold start) | `/aws/lambda/riddhi-save-products` |
| Synthetics | Home page + `products.json` checks | CloudWatch Synthetics canary |

The CloudWatch dashboard (`terraform output observability_dashboard_name`)
shows CloudFront requests/error rates, API requests/5xx/throttles/latency,
Lambda invocations/errors/throttles/duration, S3 storage, and canary results.

Alarms publish to SNS email + optional SMS:

- API Gateway 5xx
- API Gateway HTTP 429 throttles (metric filter over the JSON access log)
- Lambda errors and throttles
- CloudFront 5xx and 4xx error rates
- Synthetics canary failures

CloudFront metrics only exist in `us-east-1`, so `module.observability` takes
the `aws.us_east_1` provider alias and keeps a second SNS topic in that region
(CloudWatch alarms cannot target a cross-region SNS topic). The same
`alert_email` / `alert_sms_number` are subscribed to both topics. Confirm both
subscription emails after the first apply; an unconfirmed subscription receives
nothing.

```bash
cd infra/environments/prod
terraform apply
terraform output observability_dashboard_name
terraform output alert_topic_arn
```

Cost notes:

- CloudWatch dashboards: the first 3 are free (this stack creates one).
- Alarms: 10 free per month; this stack creates 9 (observability 7 + backups 2).
- CloudFront standard logs and S3 server logs are free to deliver; the log
  bucket is the only storage cost and expires after `log_retention_days` (90).
- API/Lambda log retention is 30 days, so CloudWatch Logs cannot grow forever.
- The synthetic canary is the one line item that is not free. The default
  `rate(1 hour)` schedule is roughly USD 0.9/month; see
  `canary_schedule` in `variables.tf`. Set `canary_enabled = false` to omit it.
- SNS email is free; SMS is billable per message and may require leaving the
  SNS SMS sandbox. Leave `alert_sms_number` empty to stay email-only.

### Uptime monitoring and status page (manual)

CloudWatch Synthetics covers availability inside AWS. For an independent
second opinion and a public status page, use a free UptimeRobot (or Pingdom)
monitor outside AWS:

1. Create an HTTP(s) monitor for the CloudFront domain, checking `/` and
   `/products.json` every 5 minutes.
2. Add `alert_email` (and optionally SMS) as the alert contact.
3. Enable the built-in public status page and point it at the same monitors.
4. Keep the CloudWatch canary as the in-AWS check; the external monitor is
   what catches an AWS/CloudFront outage or a DNS problem.

These are external accounts, so they are intentionally not Terraform-managed
here (no API keys in state). If you later want them codified, add the provider
and its API key as a repository secret.

## Automated backups and DR (issue #41)

`module.backup` protects the two non-reproducible data sets and adds no new SNS
topic or subscription:

| Resource | Purpose | Cost |
| --- | --- | --- |
| Site-bucket versioning + noncurrent/delete-marker expiry | Undo accidental delete/overwrite of `products.json` or `products/*` | free to enable; bounded storage |
| `riddhi-backup-products` Lambda + daily EventBridge rule | Snapshot `products.json`, incrementally copy changed photos | ~30 invocations/mo (free tier) |
| Private `riddhi-siddhi-gift-pack-backups` bucket | `products/<date>/` snapshots (90-day expiry) + `images/` copies | ~0.25 MB snapshots + ~11 MB photos once |
| Two alarms on the existing ops SNS topic | Failures and "did not run" | free (alarms 1–10) |

`lambda/backup-products/index.mjs` is bundled by `npm run build:lambda` into
`dist-lambda/backup-products`, which Terraform zips at apply time. No npm
install happens in Lambda, and the function is not in a VPC (no NAT Gateway).

One-time operator step: re-apply `infra/bootstrap` once after pulling this
change. `bootstrap/backup.tf` grants the Terraform CI role permission to manage
the backup bucket, the Lambda, its log group and the EventBridge rule; without
it the `terraform.yml` apply will fail with `AccessDenied`. The site bucket's
`PutBucketVersioning` permission is added in `bootstrap/cicd.tf` too. If
versioning was already enabled manually, `infra/scripts/import-live.sh` imports
it into state instead of trying to create it.

Restore steps (including restoring from an S3 version or delete marker) are in
[README.md](../README.md#backups--disaster-recovery-issue-41).

## AWS WAF, rate limiting and DDoS (issue #128)

> **Currently disabled until launch to save cost.** `enable_waf` defaults to
> `false`, so `module.waf` is not created and the web ACL's ~$9/month
> pay-as-you-go charge is not billed. When the site is ready to go live, set
> `enable_waf = true` in `terraform.tfvars` and apply — the web ACL is recreated
> and re-attached to CloudFront. Until then `verify-launch-gates.sh` reports the
> WAF gate as `FAIL`, which is expected and must be green before launch.

`module.waf` creates a **CLOUDFRONT-scoped WAFv2 web ACL** in `us-east-1`, and
the `static-site` module attaches it to the distribution via `web_acl_id`. It
has four rules (the Free plan allows five):

| Rule | Type | Purpose |
| --- | --- | --- |
| `aws-ip-reputation` | AWS Managed Rules | Block known-bad source IPs |
| `aws-common` | AWS Managed Rules (Core) | OWASP-style common attacks |
| `aws-known-bad-inputs` | AWS Managed Rules | Malformed / exploit payloads |
| `rate-limit-per-ip` | Rate-based | Block one IP above `waf_rate_limit` (default 2,000) per 5 min |

**Rate limiting on the API is separate and free.** Every `/api/*` route (login,
history, rollback, presign, process-image, publish and contact) is throttled at
API Gateway (`aws_api_gateway_method_settings.routes`), and login has an extra
per-IP/account lockout in `shared/login-throttle.mjs`. Those endpoints live on
API Gateway, not CloudFront, so the CloudFront WAF does not inspect them.

### Cost: use the CloudFront flat-rate Free plan ($0/month)

AWS WAF has **no standalone free tier**. Pay-as-you-go is about **$5/WebACL +
$1/rule/month + $0.60/million requests** — roughly **$9/month even when idle**.
To get WAF at **$0 with no usage billing and no overage charges**, put the
distribution on the **CloudFront flat-rate Free plan** (1M requests + 100 GB per
month, up to 5 WAF rules, DDoS included). This site does ~4k–16k requests and
<0.4 GB a month, so it stays at $0.

| Billing model | Idle | At current traffic |
| --- | --- | --- |
| Pay-as-you-go WAF | ~$9/month | ~$9/month |
| **CloudFront flat-rate Free plan** | **$0** | **$0 (no overage)** |
| Shield Advanced | — | ~$3,000/month (do **not** enable) |

Shield **Standard** DDoS protection is automatic and free on every CloudFront
distribution; the issue's "Shield alarms/monitoring" is satisfied by Shield
Standard plus the existing CloudWatch alarms, with **no** Shield Advanced
subscription.

### One-time manual step: switch to the Free plan

The plan switch is **console-only** — there is no CloudFront/WAF/Terraform API
for it (confirmed against the AWS SDK/CLI). Order matters:

1. `terraform apply` first, so the WAF web ACL exists and is associated (a plan
   requires a web ACL to stay associated).
2. CloudFront console → select the distribution → **Pricing plan** → choose
   **Free** → save.
3. Confirm the distribution still shows the web ACL and the console usage
   tracker reads well under 100%.

Between step 1 and step 2 WAF bills pay-as-you-go prorated hourly, so switch the
same day (a few cents).

> The account must be on the **Paid** plan to use flat-rate plans (Free Tier
> accounts are excluded); this account is already `accountPlanType = PAID`.
> While on a plan the web ACL must remain associated — do not remove it. To pause
> WAF cost before launch, set `enable_waf = false` (see the note at the top of
> this section) instead of manually detaching the ACL.

### CI permission (one-time)

Re-apply `infra/bootstrap` once after pulling this change: `bootstrap/waf.tf`
grants the Terraform CI role `wafv2:*` (plus optional WAF log permissions).
Without it the `terraform.yml` apply fails with `AccessDenied`.

### Verify

```bash
# While WAF is enabled the WebACLId is the WAF ARN. It is empty ("None") while
# enable_waf = false, which is expected until launch:
aws cloudfront get-distribution-config --id "$CLOUDFRONT_DISTRIBUTION_ID" \
  --region us-east-1 --query 'DistributionConfig.WebACLId' --output text
```

`infra/scripts/verify-launch-gates.sh` checks that the WebACL is associated. It
no longer requires Shield Advanced (which would cost ~$3,000/month).

## Automating plan/apply in GitHub Actions

`.github/workflows/terraform.yml` runs Terraform from CI, so nobody has to run
it locally:

| Event | Job | What it does |
| --- | --- | --- |
| Pull request touching `infra/**`, `lambda/**` or the shared publish code | `plan` | `terraform plan`, posted to the run summary. Read-only. |
| Push to `main` touching those paths, or manual run | `apply` | `plan -out`, then `apply` that exact plan — **paused by the `production` Environment's required reviewers**. |

`plan` runs only for same-repo PRs (fork PRs get no secrets/OIDC). The `apply`
job is attached to the `production` GitHub Environment, so set its **required
reviewers** (Settings → Environments → `production`) if you have not already —
that is the human approval gate.

**One-time setup for CI (all from the `bootstrap` outputs):**

1. Run `infra/bootstrap` once by hand (above) — it creates the backend *and*
   the `riddhi-terraform` OIDC role the workflow assumes. That role is
   separate from `riddhi-cicd` because Terraform needs create/modify rights,
   not just S3 sync.
2. Repo → Settings → Secrets and variables → Actions:
   - Secret **`AWS_TF_ROLE_ARN`** = bootstrap output `terraform_role_arn`
   - Secret **`TF_ALERT_EMAIL`** = the budget alert address
   - Variables **`TF_STATE_BUCKET`** / **`TF_LOCK_TABLE`** = bootstrap outputs
     (defaults match the bootstrap defaults, so they are optional)
   - `AWS_REGION` = `ap-south-1`

After the one-time **import** below, CI owns the stack: every PR shows a plan,
and an approved merge applies it.

## Adopting the existing live resources

The production resources are already in Terraform state, so this migration is
done. `import-live.sh` is the one-time path for adopting hand-built resources
on a fresh account (it replaces what `adopt.sh` does for CloudFormation). It
imports straight into the S3 backend created by `bootstrap`, so CI reads the
same state — no local-then-migrate step:

```bash
# 1. Only if a legacy stack still exists. Every resource is
#    DeletionPolicy: Retain, so nothing is deleted — but two sources of truth
#    can never both manage them. Production has no riddhi-site stack:
aws cloudformation describe-stacks --stack-name riddhi-site --region ap-south-1
aws cloudformation delete-stack --stack-name riddhi-site --region ap-south-1

# 2. Import adopts the bucket, distribution, OAC, functions, OIDC provider,
#    role, inline policy, policies, SNS and budget, and writes to S3:
cd infra
TF_VAR_alert_email=you@example.com ./scripts/import-live.sh            # dry run
TF_VAR_alert_email=you@example.com ./scripts/import-live.sh --execute  # import
```

The script runs `terraform init` against the state backend
(`TF_STATE_BUCKET` / `TF_STATE_KEY`, defaults in the script) and then imports
each resource, skipping any already in state. A `terraform plan` afterwards
shows the only remaining drift — re-derived config the hand-built account never
had (tags, a comment, the lifecycle rule, the never-confirmed SNS
subscription):

```bash
cd infra/environments/prod
terraform plan && terraform apply
```

Once the state lives in S3, `.github/workflows/terraform.yml` owns the stack:
open a PR to see a plan, merge to `main` to apply it (after approval).

## Drift detection

```bash
cd infra/environments/prod
terraform plan    # diffs declared config against live state
```

If the config and the real AWS resources drift (someone clicked in the
console), `plan` reports it exactly like CloudFormation's drift detection, and
`apply` converges.

## Clean teardown

```bash
cd infra/environments/prod
terraform destroy          # removes every resource EXCEPT what needs a manual
                           # step (see below); nothing is recreated.

cd ../bootstrap
terraform destroy          # finally, the state backend itself
```

Manual steps afterwards:

- S3 **bucket contents** are preserved (`force_destroy = false`); delete the
  objects yourself if the bucket must go entirely. Terraform deletes the bucket
  only after it is empty.
- The two **SecureString parameters** (`/riddhi/prod/GITHUB_TOKEN`,
  `/riddhi/prod/JWT_SECRET`) are created out-of-band by
  `infra/scripts/set-secrets.sh` and are not in Terraform state, so `destroy`
  leaves them behind. Remove them by hand if they are no longer needed:
  `aws ssm delete-parameter --name /riddhi/prod/GITHUB_TOKEN` (and `.../JWT_SECRET`).
- The **github-oidc role** must outlive nothing — the `CloudFrontInvalidation`
  scope is per-distribution, so once the distribution is gone the role has
  nothing to act on. GitHub variables like `AWS_ROLE_ARN` should be removed by
  hand.
- CloudFront distributions take a few minutes to delete; `terraform destroy`
  waits for it.

> Note: the free-tier guidelines still apply: no Route 53 and `PriceClass_200`.
> AWS WAF (issue #128) is included at **$0/month** on the CloudFront flat-rate
> Free plan — see "AWS WAF, rate limiting and DDoS". The only compute is the
> admin API Lambda/API Gateway (issue #130), which stays inside the free tier at
> publish volumes. It is the reason the static site cost (~USD 0.10/month) is no
> longer the whole bill, but at admin-publish traffic the added cost rounds to
> zero.

## Adding the custom domain later

Leave `custom_domain` and `acm_certificate_arn` empty (the default). When you
own a domain, set `custom_domain` and pass the ACM certificate ARN — the
distribution switches `viewer_certificate` to an SNI cert and the S3 CORS
origin updates automatically. ACM certs live in `us-east-1`, so issue them
with the `aws.us_east_1` provider.
