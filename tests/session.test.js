import { describe, expect, test, beforeEach, afterEach, vi } from "vitest";

const s3State = { body: null, throwGet: false, throwPut: false, puts: [] };
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client { async send(cmd) { return cmd._run(s3State); } }
  class GetObjectCommand { constructor(i){ this.i=i; } _run(s){ if(s.throwGet) throw new Error("no"); return { Body:{ transformToString: async()=>s.body } }; } }
  class PutObjectCommand { constructor(i){ this.i=i; } _run(s){ if(s.throwPut) throw new Error("no"); s.puts.push(this.i); return {}; } }
  return { S3Client, GetObjectCommand, PutObjectCommand };
});

const { signSession, verifySessionToken, verifySession, isRevoked, revokeSession, verifyRequestSession, __resetSessionStoreForTests } = await import("../shared/session.mjs");

const envKeys = ["JWT_SECRET","SESSION_TTL_HOURS","ENQUIRIES_BUCKET","S3_BUCKET","AWS_REGION"];
let saved;
beforeEach(() => {
  saved = {}; for (const k of envKeys) saved[k]=process.env[k];
  process.env.JWT_SECRET = "test-secret";
  delete process.env.ENQUIRIES_BUCKET; delete process.env.S3_BUCKET;
  s3State.body = null; s3State.throwGet = false; s3State.throwPut = false; s3State.puts = [];
  __resetSessionStoreForTests();
  vi.useRealTimers();
});
afterEach(() => {
  for (const k of envKeys) { if (saved[k]===undefined) delete process.env[k]; else process.env[k]=saved[k]; }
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
    const sig = createHmac("sha256","test-secret").update(payload).digest("base64url");
    expect(verifySessionToken(`${payload}.${sig}`, "test-secret")).toBeNull();
  });

  test("verifySessionToken rejects expired/wrong sub/missing jti", async () => {
    const { createHmac } = await import("node:crypto");
    const sign = (obj) => { const p=Buffer.from(JSON.stringify(obj)).toString("base64url"); return `${p}.${createHmac("sha256","test-secret").update(p).digest("base64url")}`; };
    expect(verifySessionToken(sign({ sub:"user", jti:"j", iat:1, exp:Date.now()+10000 }), "test-secret")).toBeNull();
    expect(verifySessionToken(sign({ sub:"admin", jti:"j", iat:1, exp:Date.now()-1000 }), "test-secret")).toBeNull();
    expect(verifySessionToken(sign({ sub:"admin", iat:1, exp:Date.now()+10000 }), "test-secret")).toBeNull();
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

  test("durable store load/save and fallback", async () => {
    process.env.S3_BUCKET = "bucket";
    __resetSessionStoreForTests();
    s3State.body = JSON.stringify({ revoked: { j1: Date.now()+100000 } });
    expect(await isRevoked("j1")).toBe(true);
    // cache hit
    expect(await isRevoked("j1")).toBe(true);
    await revokeSession("j2", Date.now()+100000);
    expect(s3State.puts.length).toBeGreaterThan(0);
    // save fallback on error
    s3State.throwPut = true;
    await revokeSession("j3", Date.now()+100000);
    expect(await isRevoked("j3")).toBe(true);
  });

  test("load fallback on S3 error keeps memory", async () => {
    process.env.S3_BUCKET = "bucket";
    __resetSessionStoreForTests();
    s3State.throwGet = true;
    expect(await isRevoked("none")).toBe(false);
  });

  test("isRevoked true for missing jti", async () => {
    expect(await isRevoked("")).toBe(true);
  });
});
