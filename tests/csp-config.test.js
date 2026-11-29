import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = (rel) => readFileSync(resolve(root, rel), "utf8");

const tf = read("infra/modules/static-site/main.tf");
const cf = read("provision/cloudformation/site.yaml");
const verify = read("provision/cloudformation/verify-live-headers.sh");
const smoke = read("tests/cloudfront/admin-csp.spec.js");
const smokeConfig = read("playwright.cloudfront.config.js");
const moduleVars = read("infra/modules/static-site/variables.tf");
const prodMain = read("infra/environments/prod/main.tf");
const prodVars = read("infra/environments/prod/variables.tf");
const workflow = read(".github/workflows/terraform.yml");

test("Terraform admin CSP pins the API origin and the site bucket host", () => {
  const admin = tf.split("csp_admin = join(")[1] || "";
  expect(admin).toContain("connect-src 'self' ${var.admin_api_origin} ${local.csp_admin_upload_origin};");
  expect(tf).toContain(
    'csp_admin_upload_origin = "https://${var.bucket_name}.s3.${data.aws_region.current.region}.amazonaws.com"'
  );
  expect(admin).not.toContain("*.");
});

test("CloudFormation admin CSP pins the same two origins", () => {
  const adminCsp =
    cf.split("\n").find((line) => line.includes("frame-src 'none'") && line.includes("connect-src")) || "";
  expect(adminCsp).toContain(
    "connect-src 'self' ${AdminApiOrigin} https://${BucketName}.s3.${AWS::Region}.amazonaws.com;"
  );
  expect(adminCsp).not.toContain("*.");
});

test("Terraform public CSP pins the contact API origin and drops the execute-api wildcard", () => {
  const publicCsp = (tf.split("csp_public = join(")[1] || "").split("csp_admin = join(")[0];
  expect(publicCsp).toContain("${var.public_api_origin};");
  expect(publicCsp).not.toContain("execute-api");
  expect(tf).not.toContain("https://*.execute-api.");
  expect(moduleVars).toContain('variable "public_api_origin"');
  expect(prodVars).toContain('variable "public_api_origin"');
  expect(prodMain).toContain("public_api_origin                 = var.public_api_origin");
  expect(workflow).toContain('echo "TF_VAR_public_api_origin=$origin"');
});

test("CloudFormation public CSP pins the same API origin", () => {
  const publicCsp =
    cf.split("\n").find((line) => line.includes("frame-src 'self'") && line.includes("connect-src")) || "";
  expect(publicCsp).toContain("${PublicApiOrigin};");
  expect(publicCsp).not.toContain("execute-api");
  expect(cf).not.toContain("https://*.execute-api.");
  expect(cf).toContain("PublicApiOrigin: !Ref AdminApiOrigin");
});

test("live verification and the CloudFront smoke check both CSPs", () => {
  expect(verify).toContain("check_public_connect_src");
  expect(verify).toContain("check_admin_connect_src");
  expect(verify).toContain("PUBLIC_API_ORIGIN=\"${PUBLIC_API_ORIGIN:-$ADMIN_API_ORIGIN}\"");
  expect(verify).toContain("--public-api-origin");
  expect(smoke).toContain("securitypolicyviolation");
  expect(smoke).toContain("connect-src");
  expect(smokeConfig).toContain("ADMIN_API_ORIGIN");
});
