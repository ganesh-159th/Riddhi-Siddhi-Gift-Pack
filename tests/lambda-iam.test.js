import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tf = readFileSync(resolve(root, "infra/modules/save-products-api/main.tf"), "utf8");

const policyDoc = tf.split('data "aws_iam_policy_document" "lambda" {')[1].split("\nresource ")[0];
const statements = Object.fromEntries(
  [...policyDoc.matchAll(/statement\s*\{([\s\S]*?)\n\s{2}\}/g)].map((m) => [
    /sid\s*=\s*"([^"]+)"/.exec(m[1])?.[1] || "",
    m[1],
  ])
);

test("Lambda role grants narrowly scoped product image read/write", () => {
  const stmt = statements.ReadWriteProductImages || "";
  expect(stmt).toContain('actions   = ["s3:GetObject", "s3:PutObject"]');
  expect(stmt).toContain('resources = ["${var.s3_bucket_arn}/products/*"]');
});

test("Lambda role grants narrowly scoped admin state read/write", () => {
  const stmt = statements.ManageAdminState || "";
  expect(stmt).toContain('actions   = ["s3:GetObject", "s3:PutObject"]');
  expect(stmt).toContain('resources = ["${var.enquiries_bucket_arn}/admin/*"]');
});

test("existing least-privilege statements remain unchanged", () => {
  expect(statements.ListProductImages).toContain('actions   = ["s3:ListBucket"]');
  expect(statements.ListProductImages).toContain('variable = "s3:prefix"');
  expect(statements.ListProductImages).toContain('values   = ["products/*"]');
  expect(statements.DeleteOrphanImages).toContain('actions   = ["s3:DeleteObject"]');
  expect(statements.DeleteOrphanImages).toContain('resources = ["${var.s3_bucket_arn}/products/*"]');
  expect(statements.SaveEnquiries).toContain('actions   = ["s3:PutObject"]');
  expect(statements.SaveEnquiries).toContain('resources = ["${var.enquiries_bucket_arn}/enquiries/*"]');
  expect(policyDoc).not.toContain('resources = ["*"]');
});
