import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { verifyBuildEnv } from "../scripts/verify-build-env.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const VITE_BIN = join(ROOT, "node_modules", "vite", "bin", "vite.js");
const apiUrl = (process.env.VITE_AWS_API_URL || "").trim().replace(/\/+$/, "");

function build(outDir, builtApiUrl) {
  execFileSync(process.execPath, [VITE_BIN, "build", "--outDir", outDir, "--emptyOutDir"], {
    cwd: ROOT,
    env: { ...process.env, VITE_AWS_API_URL: builtApiUrl },
    stdio: "pipe",
  });
}

function withTempBuild(builtApiUrl, check) {
  const outDir = mkdtempSync(join(tmpdir(), "rsp-build-"));
  try {
    build(outDir, builtApiUrl);
    return check(outDir);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

describe("production build", () => {
  test("bakes the AWS API base URL into the emitted bundles", () => {
    expect(apiUrl, "Set VITE_AWS_API_URL before running npm test in CI.").toBeTruthy();
    withTempBuild(apiUrl, (outDir) => {
      expect(() => verifyBuildEnv({ distDir: outDir, apiUrl })).not.toThrow();
    });
  }, 60_000);

  test("rejects a build made without an AWS API URL", () => {
    withTempBuild("", (outDir) => {
      expect(() => verifyBuildEnv({ distDir: outDir, apiUrl })).toThrow(/does not contain|empty/i);
    });
  }, 60_000);
});
