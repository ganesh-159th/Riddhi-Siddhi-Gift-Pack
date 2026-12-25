# Ops runbook (launch / issue #183)

Short, practical owner notes for operating the live site. Fill in the owner/contact fields and keep this file current.

## Owner / on-call

- **Primary owner / on-call:** TODO (name)
- **Contact:** TODO (phone/email)
- **Backup contact:** TODO (name/phone/email)
- **Escalation / status contact:** TODO (where to post status, e.g. WhatsApp/Slack/email)
- **AWS account/region:** `352329341119` / `ap-south-1` (CloudFront metrics/alarms also use `us-east-1`)

## Who gets alerts

Alerts are wired by Terraform (`infra/modules/observability`, `infra/modules/cost-guardrails`, backup alarms).

- Set real destinations in `infra/environments/prod/terraform.tfvars` (do not commit secrets/real personal values):
  - `alert_email = "owner@example.com"`
  - `alert_sms_number = "+91..."` (optional; E.164; SNS SMS may require leaving SMS sandbox)
- Apply: `cd infra/environments/prod && terraform init -backend-config=backend.hcl && terraform apply`
- **Confirm subscriptions:** SNS email subscriptions require clicking the confirmation link in both regions/topics created by observability (primary + `us-east-1` CloudFront alarms). Until confirmed, alerts are not delivered.
- Test: trigger a known alarm or use SNS publish in console; record evidence in the issue/launch notes.

## Monitoring / uptime

- Dashboard/alarms/logs: see `terraform -chdir=infra/environments/prod output observability_dashboard_name` and CloudWatch alarms in `ap-south-1` + `us-east-1`.
- API/Lambda logs: `/aws/apigateway/riddhi-save-products-access`, `/aws/lambda/riddhi-save-products`.
- CloudFront/S3 access logs: `s3://<logs_bucket>/cloudfront/` and `s3://<logs_bucket>/s3-access/`.
- Synthetics canary: controlled by `canary_enabled` / `canary_schedule` in prod tfvars (default off; hourly when enabled). Record the chosen setting.
- External uptime/status (manual, not Terraform-managed): create an external monitor for `/` and `/products.json` (e.g. UptimeRobot), point alerts to the owner contact above, and enable a public status page if used. Record URL/contact here:
  - **Uptime monitor:** TODO
  - **Status page:** TODO

## Release checklist (issue #185)

Follow this path for every production release:

1. **PR ready**: changes are on a branch/PR (no direct pushes to `main`), scope reviewed, secrets not committed.
2. **CI green**: required checks pass on the PR (at minimum: `Quality gates (lint, tests, build)`, `E2E (landing + admin)`, `Visual regression (UI gate)`, `Dependency audit (npm audit)`; include `Terraform (fmt + validate)` / `Dependency review` when they run). Resolve or explicitly accept any security findings.
3. **Review + approval**: required reviewer approves; CODEOWNERS review for infra/workflows/backend changes.
4. **Merge to `main`**: merge only after checks/reviews are satisfied (branch protection should enforce this).
5. **Deploy**: `Deploy` workflow runs on `main` (or manual dispatch on `main`). Approve the `production` environment gate when prompted.
6. **Smoke test**: confirm `Deploy` smoke step passed, then verify live site:
   - `npm run verify:live-headers`
   - `curl -I "$SITE_URL/products.json"` and spot-check `/`, key pages, and admin login as needed.
   - For launch/UAT changes, run `docs/launch-uat-182.md` / `infra/scripts/verify-launch-gates.sh` and attach evidence.
7. **Record evidence**: note the commit SHA, deploy run URL, smoke result, and any gate report in the issue/PR.
8. **Rollback if needed**: if smoke or live verification fails, restore the pre-deploy snapshot (automatic on deploy failure; manual command below) and re-run smoke. Do not roll back `products/*`.

## Deploy

- Normal deploy: merge to `main`; GitHub Actions `Deploy` workflow builds, snapshots live site to `s3://<site-bucket>/rollbacks/<sha>/`, syncs `dist/`, invalidates CloudFront, smoke-tests.
- Required repo settings: `AWS_ROLE_ARN` secret; `AWS_REGION`, `S3_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID`, `SITE_URL`, `AWS_API_URL` vars.
- Manual run: Actions -> `Deploy` -> Run workflow (main only).
- Verify: `npm run verify:live-headers` and check `SITE_URL/products.json`.

## Rollback

- **Automatic:** `deploy.yml` restores the previous `rollbacks/<sha>/` snapshot on failure and re-invalidates CloudFront.
- **Manual (emergency):**
  ```bash
  aws s3 ls s3://$S3_BUCKET/rollbacks/ --region ${AWS_REGION:-ap-south-1} | tail
  aws s3 sync s3://$S3_BUCKET/rollbacks/<sha>/ s3://$S3_BUCKET/ --delete --exclude "rollbacks/*" --exclude "products/*" --region ${AWS_REGION:-ap-south-1}
  aws cloudfront create-invalidation --distribution-id $CLOUDFRONT_DISTRIBUTION_ID --paths "/*" --region ${AWS_REGION:-ap-south-1}
  ```
- Do not roll back `products/*` (admin-owned images/data). Rollback retention is 7 days.

## Backup and restore drill

- Backup: daily Lambda copies `products.json` snapshots and changed product images to the backup bucket; alarms notify on failure/missed runs.
- Verify backup (read-only):
  ```bash
  ./infra/scripts/verify-backup.sh
  ```
- Restore drill (non-destructive; removes its staging objects):
  ```bash
  ./infra/scripts/restore-drill.sh
  ```
- Restore `products.json` (real recovery): copy chosen snapshot/version to `public/products.json`, commit, push to `main` (deploy publishes). See README "Backups & disaster recovery".
- Restore an image: copy from backup bucket to site bucket `products/<key>`, invalidate that path, then re-save product metadata in admin if needed.

## Rotate secrets / credentials

- Backend secrets are SSM SecureString parameters (`/riddhi/prod/GITHUB_TOKEN`, `/riddhi/prod/JWT_SECRET`, `/riddhi/prod/ADMIN_TOKEN`); created out-of-band (not Terraform state).
- Rotate before PAT expiry; quarterly is a good default. Use a fine-grained GitHub PAT scoped to this repo only (Contents: Read and write, Metadata: Read), short expiry.
  ```bash
  GITHUB_TOKEN=<new-fine-grained-pat> JWT_SECRET="$(openssl rand -hex 32)" \
    ADMIN_TOKEN="$(openssl rand -hex 32)" ./infra/scripts/set-secrets.sh
  ```
- Rotating `JWT_SECRET` signs out existing admin sessions. Revoked/compromised credentials must be revoked at source and rotated; overwriting SSM alone does not invalidate an old token.
- Also review GitHub Actions secrets/vars and AWS IAM/OIDC role if access changes.

## Launch-gate evidence

Run and attach report/output when closing launch ops issues:
```bash
AWS_API_URL=... SITE_URL=... S3_BUCKET=... ENQUIRIES_BUCKET=... CLOUDFRONT_DISTRIBUTION_ID=... \
  ./infra/scripts/verify-launch-gates.sh --report test-results/launch-gates.md
```
Also attach `verify-backup.sh` / `restore-drill.sh` output and the CloudWatch/SNS confirmation evidence.
