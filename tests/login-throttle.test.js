import { describe, expect, test, beforeEach, afterEach, vi } from "vitest";
import { createS3StateMock } from "./s3-state.js";

const s3 = createS3StateMock();
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class { async send(cmd) { return s3.send(cmd); } },
  GetObjectCommand: class { constructor(i) { this.input = i; } },
  PutObjectCommand: class { constructor(i) { this.input = i; } },
}));

const { checkLoginThrottle, recordLoginFailure, clearLoginFailures, ThrottleStoreError, __resetLoginThrottleForTests } = await import("../shared/login-throttle.mjs");

const envKeys = ["ENQUIRIES_BUCKET", "S3_BUCKET", "AWS_REGION", "ADMIN_LOGIN_MAX_ATTEMPTS", "ADMIN_LOGIN_WINDOW_MS", "ADMIN_LOGIN_LOCK_MS", "ADMIN_LOGIN_MAX_LOCK_MS"];
let saved;
beforeEach(() => {
  saved = {}; for (const k of envKeys) saved[k] = process.env[k];
  delete process.env.ENQUIRIES_BUCKET; delete process.env.S3_BUCKET;
  s3.reset();
  __resetLoginThrottleForTests();
  vi.useRealTimers();
});
afterEach(() => {
  for (const k of envKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.useRealTimers();
});

const KEY = "admin/login-throttle.json";

describe("login throttle", () => {
  test("works in-memory without a durable bucket", async () => {
    process.env.ADMIN_LOGIN_MAX_ATTEMPTS = "2";
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(true);
    expect((await recordLoginFailure({ ip: "1.2.3.4", account: "admin" })).locked).toBe(false);
    expect((await recordLoginFailure({ ip: "1.2.3.4", account: "admin" })).locked).toBe(true);
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(false);
    await clearLoginFailures({ ip: "1.2.3.4", account: "admin" });
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(true);
  });

  test("persists across containers via S3 with conditional writes", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    process.env.ADMIN_LOGIN_MAX_ATTEMPTS = "2";
    await recordLoginFailure({ ip: "1.2.3.4", account: "admin" });
    expect(s3.state.puts).toHaveLength(1);
    expect(s3.state.puts[0].IfNoneMatch).toBe("*");
    // Simulate a different container reading the durable state.
    __resetLoginThrottleForTests();
    const failure = await recordLoginFailure({ ip: "1.2.3.4", account: "admin" });
    expect(failure.locked).toBe(true);
    expect(s3.state.puts[1].IfMatch).toBe('"1"');
    __resetLoginThrottleForTests();
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(false);
  });

  test("missing state object starts empty", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(true);
    await clearLoginFailures({ ip: "1.2.3.4", account: "admin" });
    expect(s3.state.objects.has(KEY)).toBe(true);
  });

  test("concurrent failures merge instead of clobbering", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    const t = Date.now();
    s3.writeExternally(KEY, { ips: { "9.9.9.9": { count: 1, last: t, lockedUntil: 0, strikes: 0 } }, accounts: {} });
    __resetLoginThrottleForTests();
    s3.state.preconditionOnce = 1;
    await recordLoginFailure({ ip: "1.2.3.4", account: "admin" });
    const persisted = JSON.parse(s3.state.objects.get(KEY).body);
    expect(persisted.ips["9.9.9.9"]).toBeDefined();
    expect(persisted.ips["1.2.3.4"]).toBeDefined();
  });

  test("fails closed on S3 read error", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(true);
    __resetLoginThrottleForTests();
    s3.state.failGet = true;
    await expect(checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).rejects.toThrow(ThrottleStoreError);
    s3.state.failGet = false;
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(true);
  });

  test("fails closed on S3 write error", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    s3.state.failPut = true;
    await expect(recordLoginFailure({ ip: "1.2.3.4", account: "admin" })).rejects.toThrow(ThrottleStoreError);
    await expect(clearLoginFailures({ ip: "1.2.3.4", account: "admin" })).rejects.toThrow(ThrottleStoreError);
    s3.state.failPut = false;
    expect((await checkLoginThrottle({ ip: "1.2.3.4", account: "admin" })).allowed).toBe(true);
  });
});
