import { describe, expect, test, beforeEach, afterEach, vi } from "vitest";
import { createS3StateMock } from "./s3-state.js";

const s3 = createS3StateMock();
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class { async send(cmd) { return s3.send(cmd); } },
  GetObjectCommand: class { constructor(i) { this.input = i; } },
  PutObjectCommand: class { constructor(i) { this.input = i; } },
}));

const { signSession, verifySessionToken, verifySession, isRevoked, revokeSession, verifyRequestSession, SessionStoreError, __resetSessionStoreForTests } = await import("../shared/session.mjs");

const envKeys = ["JWT_SECRET", "SESSION_TTL_HOURS", "ENQUIRIES_BUCKET", "S3_BUCKET", "AWS_REGION"];
let saved;
beforeEach(() => {
  saved = {}; for (const k of envKeys) saved[k] = process.env[k];
  process.env.JWT_SECRET = "test-secret";
  delete process.env.ENQUIRIES_BUCKET; delete process.env.S3_BUCKET;
  s3.reset();
  __resetSessionStoreForTests();
  vi.useRealTimers();
});
afterEach(() => {
  for (const k of envKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.useRealTimers();
});

describe("session", () => {
  test("signSession requires secret and respects ttl", () => {
    expect(() => signSession("")).toThrow(/JWT_SECRET/);
    const s = signSession("test-secret", 1);
    expect(s.token).toContain(".");
    expect(s.exp).toBeGreaterThan(Date.now());
    expect(s.jti).toBeTruthy();
  });

  test("verifySessionToken rejects invalid tokens", async () => {
    expect(verifySessionToken(null, "test-secret")).toBeNull();
    expect(verifySessionToken("bad", "test-secret")).toBeNull();
    expect(verifySessionToken("a.b.c", "test-secret")).toBeNull();
    expect(verifySessionToken("", "test-secret")).toBeNull();
    // bad base64 payload/signature
    expect(verifySessionToken("%%% .%%%", "test-secret")).toBeNull();
    // valid shape but bad signature
    const s = signSession("test-secret", 1);
    const [p] = s.token.split(".");
    expect(verifySessionToken(`${p}.YmFk`, "test-secret")).toBeNull();
    // bad JSON payload with valid signature
    const payload = Buffer.from("not-json").toString("base64url");
    const { createHmac } = await import("node:crypto");
    const sig = createHmac("sha256", "test-secret").update(payload).digest("base64url");
    expect(verifySessionToken(`${payload}.${sig}`, "test-secret")).toBeNull();
  });

  test("verifySessionToken rejects expired/wrong sub/missing jti", async () => {
    const { createHmac } = await import("node:crypto");
    const sign = (obj) => { const p = Buffer.from(JSON.stringify(obj)).toString("base64url"); return `${p}.${createHmac("sha256", "test-secret").update(p).digest("base64url")}`; };
    expect(verifySessionToken(sign({ sub: "user", jti: "j", iat: 1, exp: Date.now() + 10000 }), "test-secret")).toBeNull();
    expect(verifySessionToken(sign({ sub: "admin", jti: "j", iat: 1, exp: Date.now() - 1000 }), "test-secret")).toBeNull();
    expect(verifySessionToken(sign({ sub: "admin", iat: 1, exp: Date.now() + 10000 }), "test-secret")).toBeNull();
  });

  test("revocation works in-memory and prunes expired", async () => {
    const s = signSession("test-secret", 1);
    expect(await isRevoked(s.jti)).toBe(false);
    await revokeSession(s.jti, Date.now() - 1000); // expired revocation gets pruned
    expect(await isRevoked(s.jti)).toBe(false);
    await revokeSession(s.jti, s.exp);
    expect(await isRevoked(s.jti)).toBe(true);
    expect(await verifySession(s.token, "test-secret")).toBeNull();
  });

  test("verifyRequestSession reads cookie then body fallback", async () => {
    const s = signSession("test-secret", 1);
    const reqCookie = { headers: new Headers({ cookie: `rsp_admin_session=${s.token}` }) };
    expect((await verifyRequestSession(reqCookie, {}, "test-secret"))?.jti).toBe(s.jti);
    const reqBody = { headers: new Headers() };
    expect((await verifyRequestSession(reqBody, { token: s.token }, "test-secret"))?.jti).toBe(s.jti);
    expect(await verifyRequestSession({ headers: new Headers() }, {}, "test-secret")).toBeNull();
  });

  test("durable store load/save uses conditional writes", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    __resetSessionStoreForTests();
    s3.writeExternally("admin/revoked-sessions.json", { revoked: { j1: Date.now() + 100000 } });
    expect(await isRevoked("j1")).toBe(true);
    expect(await isRevoked("j1")).toBe(true); // cache hit
    await revokeSession("j2", Date.now() + 100000);
    expect(s3.state.puts.length).toBe(1);
    expect(s3.state.puts[0].IfMatch).toBe('"1"');
    expect(await isRevoked("j2")).toBe(true);
  });

  test("missing state object starts empty and uses If-None-Match", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    expect(await isRevoked("none")).toBe(false);
    await revokeSession("j1", Date.now() + 100000);
    expect(s3.state.puts[0].IfNoneMatch).toBe("*");
    expect(await isRevoked("j1")).toBe(true);
  });

  test("concurrent revocations merge instead of clobbering", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    const exp = Date.now() + 100000;
    await revokeSession("existing", exp);
    s3.writeExternally("admin/revoked-sessions.json", { revoked: { existing: exp, fromOtherContainer: exp } });
    __resetSessionStoreForTests();
    s3.state.preconditionOnce = 1;
    await revokeSession("mine", exp);
    expect(await isRevoked("existing")).toBe(true);
    expect(await isRevoked("fromOtherContainer")).toBe(true);
    expect(await isRevoked("mine")).toBe(true);
    expect(s3.state.puts.length).toBeGreaterThanOrEqual(3);
  });

  test("fails closed on S3 read error without trusting stale cache", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    const s = signSession("test-secret", 1);
    expect((await verifySession(s.token, "test-secret"))?.jti).toBe(s.jti);
    __resetSessionStoreForTests();
    s3.state.failGet = true;
    expect(await isRevoked(s.jti)).toBe(true);
    expect(await verifySession(s.token, "test-secret")).toBeNull();
    s3.state.failGet = false;
    expect((await verifySession(s.token, "test-secret"))?.jti).toBe(s.jti);
  });

  test("fails closed on S3 write error", async () => {
    process.env.ENQUIRIES_BUCKET = "state-bucket";
    const s = signSession("test-secret", 1);
    s3.state.failPut = true;
    await expect(revokeSession(s.jti, s.exp)).rejects.toThrow(SessionStoreError);
    expect(await verifySession(s.token, "test-secret")).toBeNull();
    s3.state.failPut = false;
    await revokeSession(s.jti, s.exp);
    expect(await verifySession(s.token, "test-secret")).toBeNull();
    expect(await isRevoked(s.jti)).toBe(true);
  });

  test("isRevoked true for missing jti", async () => {
    expect(await isRevoked("")).toBe(true);
  });
});
