# Live CloudFront E2E/UAT Smoke (Issue #182)

Launch gate before opening to public traffic. Run on the live CloudFront URL after a green deploy to `main`.

## Inputs / access
- `SITE_URL` (default `https://dd4hzdnwrj3px.cloudfront.net`)
- `AWS_API_URL` / `ADMIN_API_ORIGIN` (API Gateway base, e.g. `https://<id>.execute-api.<region>.amazonaws.com`)
- AWS read access for S3/CloudFront/log checks (`S3_BUCKET`, `ENQUIRIES_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID`, `AWS_REGION`)
- Admin password for live admin UAT (do not record it in evidence)
- A safe test window; use clearly marked test data and clean it up

## Automated evidence (attach artifacts/logs)
```bash
# 1) Full launch-gate report (headers, backup+restore drill, audit, CWV, alarms, admin probe, CI, migration)
AWS_API_URL=... SITE_URL=... S3_BUCKET=... ENQUIRIES_BUCKET=... CLOUDFRONT_DISTRIBUTION_ID=... \
  ./infra/scripts/verify-launch-gates.sh --report test-results/launch-gates.md

# 2) Read-only public smoke on live CloudFront (no form submit/admin mutation)
npm run test:smoke:cloudfront

# 3) Live admin CSP/connect-src check (mocked API/S3 responses; no real publish)
ADMIN_API_ORIGIN=https://<api-id>.execute-api.ap-south-1.amazonaws.com SITE_URL=https://dd4hzdnwrj3px.cloudfront.net \
  npm run test:csp:cloudfront

# 3b) Live cache/header check + S3 enquiry confirmation
npm run verify:live-headers
ENQUIRIES_BUCKET=riddhi-siddhi-gift-pack-enquiries ENQUIRY_MARKER="UAT-182" \
  npm run verify:enquiry

# 4) Build/deploy sanity (from repo)
VITE_AWS_API_URL=https://<api-id>.execute-api.ap-south-1.amazonaws.com/prod npm run build && npm run verify:build
npm run test:e2e
```
Also attach the latest green `CI`, `Deploy`, and `Launch gates` workflow runs from Actions.

## Manual UAT checklist (record evidence)

| Scope | Step | Expected | Pass/Fail | Evidence (screenshot/link/notes) | Tester / date |
|---|---|---|---|---|---|
| Public | Load home on desktop | Hero/products/contact render, no broken layout |  |  |  |
| Public | Nav links (Products/Contact) | Scrolls to section, URL hash updates |  |  |  |
| Public | Product card -> modal | Modal opens with correct product, images/counter work, Esc closes |  |  |  |
| Public | WhatsApp CTA (card + nav) | Opens `wa.me/919346797060` with prefilled product/message |  |  |  |
| Public | Language switch EN/HI/TE | Visible copy switches; layout intact |  |  |  |
| Public | Mobile (390px) + desktop (1280px) | No sideways scroll; mobile menu opens/navigates/closes |  |  |  |
| Public | Unknown URL | Branded 404 page shown (HTTP 404) |  |  |  |
| Public | Console/network | No blocking console errors or failed critical network calls |  |  |  |
| Contact | Valid submission (test data) | Success message shown; no console error |  |  |  |
| Contact | S3 enquiry object created | New object in `s3://$ENQUIRIES_BUCKET/enquiries/` for the test submission |  |  |  |
| Contact | Invalid phone / empty required | Inline validation blocks submit; sane user-facing message |  |  |  |
| Contact | Honeypot/spam/rate-limit path | Request blocked (no enquiry object), user sees sane error |  |  |  |
| Admin | Login/logout | Wrong password rejected; correct password grants access; logout clears session |  |  |  |
| Admin | Create product (test) | Draft saves locally; publish creates/updates product |  |  |  |
| Admin | Image upload/presign/process | Image uploads to S3, variants/metadata processed, preview renders |  |  |  |
| Admin | Edit/publish | Change visible in admin and live site after publish/invalidation |  |  |  |
| Admin | Delete/unpublish (cleanup) | Test product removed; live site no longer shows it |  |  |  |
| Admin | History/rollback | History loads; rollback restores expected version; live site matches |  |  |  |
| Admin | Session expiry handling | Expired/invalid token prompts re-login; no stuck broken state |  |  |  |
| Deploy/cache | `products.json`/HTML cache headers | HTML and `products.json` are `no-store` (or equivalent) |  |  |  |
| Deploy/cache | Images/Sitemap/robots | Images immutable/cached; sitemap/robots 200 and current |  |  |  |
| Deploy/cache | Rollback snapshot exists | Latest `s3://$S3_BUCKET/rollbacks/<sha>/` present; restore path understood |  |  |  |

## Contact S3 verification
After a controlled live test submission (use a clearly identifiable test name/message):
```bash
ENQUIRIES_BUCKET=riddhi-siddhi-gift-pack-enquiries ENQUIRY_MARKER="UAT-182" SINCE_MINUTES=30 \
  npm run verify:enquiry
```
Expected: prints the matching enquiry JSON key (name/phone/product/source/submittedAt). Delete/ignore test data per ops decision.

## Cache/header check (live)
```bash
npm run verify:live-headers
```

## Rollback evidence
```bash
# confirm latest deploy snapshot exists
aws s3 ls s3://$S3_BUCKET/rollbacks/ --region ${AWS_REGION:-ap-south-1} | tail

# restore path (manual, emergency): sync chosen snapshot back to bucket root, then invalidate
# aws s3 sync s3://$S3_BUCKET/rollbacks/<sha>/ s3://$S3_BUCKET/ --delete --exclude "rollbacks/*" --exclude "products/*"
# aws cloudfront create-invalidation --distribution-id $CLOUDFRONT_DISTRIBUTION_ID --paths "/*"
```
Normal deploy failures auto-restore (see `deploy.yml`).

## Known non-blockers (separate issues)
- #129 custom domain/HTTPS certificate — CloudFront default domain is acceptable for this smoke.
- #128 WAF/Shield — launch-gates will report FAIL/SKIP until enabled; record as known, not #182.

## Live CSP note (fixed in repo, needs deploy)
The deployed `index.html` had an inline `<style>` for `#boot-splash` whose built hash
(`sha256-XBbQrVg34nS5GOrQfnbgK+HAIrDzsZKbu2zcvsJtDuE=`) did not match the pinned
`style-src` hash (`sha256-caYMD6dyE/...`), causing a browser CSP console error on every
page load. The style now lives in `src/site.css` and no inline `<style>` ships in `dist/`,
so no CSP violation occurs once this change is deployed to `main`. Re-run
`npm run test:smoke:cloudfront` after deploy to confirm the console is clean.

## Sign-off
- [ ] End-to-end checklist executed on live URL with evidence (screenshots/notes).
- [ ] Contact enquiry creates expected S3 object; admin publish updates live site content.
- [ ] No blocking console errors or broken network calls on critical flows.
- [ ] Rollback path understood and last deploy snapshot verified.
