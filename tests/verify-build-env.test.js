import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { findSecretMaterial, verifyBuildEnv } from "../scripts/verify-build-env.mjs";

const dirs = [];

function fakeDist(bundleCode) {
  const outDir = mkdtempSync(join(tmpdir(), "rsp-verify-"));
  dirs.push(outDir);
  mkdirSync(join(outDir, "assets"), { recursive: true });
  writeFileSync(
    join(outDir, "index.html"),
    '<!doctype html><script type="module" src="/assets/main.js"></script>',
  );
  writeFileSync(
    join(outDir, "admin.html"),
    '<!doctype html><script type="module" src="/assets/admin.js"></script>',
  );
  writeFileSync(join(outDir, "assets", "main.js"), bundleCode);
  writeFileSync(join(outDir, "assets", "admin.js"), 'const api="https://api.test";"/api/";');
  return outDir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

describe("findSecretMaterial", () => {
  test("flags known credential shapes", () => {
    expect(findSecretMaterial("token=" + ["gh", "p_", "a".repeat(36)].join(""))).toContain("GitHub token");
    expect(findSecretMaterial("pat=" + ["github", "_pat_", "A".repeat(22)].join(""))).toContain(
      "GitHub fine-grained PAT",
    );
    expect(findSecretMaterial("key=AKIA" + "IOSFODNN7EXAMPLE")).toContain("AWS access key ID");
    expect(findSecretMaterial(["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""))).toContain(
      "private key block",
    );
  });

  test("ignores ordinary build output", () => {
    expect(findSecretMaterial("https://abc.execute-api.ap-south-1.amazonaws.com/prod")).toEqual([]);
    expect(findSecretMaterial('"/api/submit-enquiry"')).toEqual([]);
    expect(findSecretMaterial("G-XXXXXXXXXX")).toEqual([]);
  });
});

describe("verifyBuildEnv secret guard", () => {
  test("throws when a bundle contains a credential", () => {
    const distDir = fakeDist(
      "const api=\"https://api.test\";const u=`${api}/api/submit-enquiry`;" +
        "const t=" + JSON.stringify(["gh", "p_", "a".repeat(36)].join("")) + ";",
    );
    expect(() => verifyBuildEnv({ distDir, apiUrl: "https://api.test" })).toThrow(/Secret material/);
  });

  test("passes a clean bundle", () => {
    const distDir = fakeDist("const api=\"https://api.test\";const u=`${api}/api/submit-enquiry`;");
    expect(() => verifyBuildEnv({ distDir, apiUrl: "https://api.test" })).not.toThrow();
  });
});
