import { describe, expect, test, beforeEach, afterEach, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { handler } from "../lambda/save-products/index.mjs";
import { signSession } from "../shared/session.mjs";
import { corsHeaders, isAllowedOrigin } from "../shared/http.mjs";
import { createS3StateMock } from "./s3-state.js";

const s3 = createS3StateMock();

const REPO = "ganesh-159th/Riddhi-Siddhi-Gift-Pack";

const event = (path, body, headers = {}) => ({
  httpMethod: "POST",
  resource: path,
  path: `/prod${path}`,
  headers: { origin: "https://example.test", ...headers },
  body: JSON.stringify(body),
  isBase64Encoded: false,
  requestContext: { requestId: "req-api" },
});

const result = (res) => ({ status: res.statusCode, body: JSON.parse(res.body || "{}"), headers: res.headers || {}, multiValueHeaders: res.multiValueHeaders || {} });

const enquiry = (overrides = {}) => ({
  name: "Rahul Jewellers",
  phone: "+91 98765 43210",
  message: "Need 500 boxes",
  tf_fill_ms: 5000,
  ...overrides,
});

beforeEach(async () => {
  process.env.GITHUB_REPO = REPO;
  process.env.GITHUB_TOKEN = "gh-token";
  process.env.JWT_SECRET = "test-secret";
  process.env.ADMIN_TOKEN = "admin-password";
  process.env.S3_BUCKET = "site-bucket";
  process.env.ENQUIRIES_BUCKET = "enquiries-bucket";
  process.env.ADMIN_ALLOWED_ORIGINS = "https://example.test";
  delete process.env.SSM_PREFIX;
  const { __resetSessionStoreForTests } = await import("../shared/session.mjs");
  const { __resetLoginThrottleForTests } = await import("../shared/login-throttle.mjs");
  s3.reset();
  vi.spyOn(S3Client.prototype, "send").mockImplementation((cmd) => s3.send(cmd));
  __resetSessionStoreForTests();
  __resetLoginThrottleForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("admin API routing", () => {
  test("issues a session token from admin-login", async () => {
    const res = result(await handler(event("/api/admin-login", { password: "admin-password" })));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.exp).toEqual(expect.any(Number));
    const setCookie = (res.multiValueHeaders["Set-Cookie"] || res.multiValueHeaders["set-cookie"] || [res.headers["set-cookie"]]).join(";");
    expect(setCookie).toContain("rsp_admin_session=");
    expect(setCookie).toContain("HttpOnly");
  });

  test("rejects a bad password", async () => {
    const res = result(await handler(event("/api/admin-login", { password: "wrong" })));
    expect(res.status).toBe(401);
    expect(res.body.ok).toBe(false);
  });

  test("rejects an unauthenticated history request", async () => {
    const res = result(await handler(event("/api/history-products", { token: "bad" })));
    expect(res.status).toBe(401);
  });

  test("accepts a signed session for history", async () => {
    const token = signSession("test-secret", 1).token;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = result(await handler(event("/api/history-products", { action: "list" }, { cookie: `rsp_admin_session=${token}` })));
    expect(res.status).toBe(200);
    expect(res.body.revisions).toEqual([]);
    expect(fetchMock).toHaveBeenCalled();
  });

  test("persists a valid enquiry to S3 instead of a forms provider", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({});
    const res = result(
      await handler(
        event("/api/submit-enquiry", {
          name: "Rahul Jewellers",
          phone: "+91 98765 43210",
          message: "Need 500 boxes",
          tf_fill_ms: 5000,
        })
      )
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0][0];
    expect(command.input.Bucket).toBe("enquiries-bucket");
    expect(command.input.Key).toMatch(/^enquiries\/\d{4}-\d{2}-\d{2}\/.+\.json$/);
    expect(JSON.parse(command.input.Body)).toMatchObject({
      form: "enquiry",
      name: "Rahul Jewellers",
      phone: "+91 98765 43210",
    });
  });

  test("does not store honeypot submissions", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({});
    const res = result(
      await handler(
        event("/api/submit-enquiry", {
          name: "Bot",
          phone: "+91 98765 43210",
          message: "Need boxes",
          tf_hp_name: "filled",
          tf_fill_ms: 5000,
        })
      )
    );
    expect(res.status).toBe(200);
    expect(res.body.honeypot).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  test("silently accepts submissions completed in under three seconds", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({});
    for (const tf_fill_ms of [0, 2999, "instant"]) {
      const res = result(
        await handler(event("/api/submit-enquiry", enquiry({ tf_fill_ms })))
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, honeypot: true });
    }
    expect(send).not.toHaveBeenCalled();
  });

  test.each([
    [
      "a URL in the name",
      { name: "https://spam.example.com" },
      "Please enter a valid business or contact name.",
    ],
    [
      "spam keywords in the name",
      { name: "Viagra Jewellers" },
      "Please enter a valid business or contact name.",
    ],
    [
      "garbage characters in the name",
      { name: "Rahul@@@" },
      "Please enter a valid business or contact name.",
    ],
    [
      "spam keywords in the message",
      { message: "Need boxes, buy now" },
      "Your message looks like spam. Please rephrase and try again.",
    ],
    [
      "garbage characters in the message",
      { message: "Need boxes $$$" },
      "Your message looks like spam. Please rephrase and try again.",
    ],
  ])("rejects %s", async (_case, overrides, error) => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({});
    const res = result(
      await handler(event("/api/submit-enquiry", enquiry(overrides)))
    );
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, error });
    expect(send).not.toHaveBeenCalled();
  });

  test.each([
    ["x-forwarded-for", "203.0.113.10, 70.41.3.18"],
    ["cf-connecting-ip", "198.51.100.20"],
  ])("returns 429 on the sixth request from one %s IP", async (header, value) => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({});
    const statuses = [];

    for (let i = 0; i < 6; i += 1) {
      const res = result(
        await handler(event("/api/submit-enquiry", enquiry(), { [header]: value }))
      );
      statuses.push(res.status);
      if (i === 5) {
        expect(res.body).toEqual({
          ok: false,
          error: "Too many submissions. Please wait a moment and try again.",
        });
      }
    }

    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(send).toHaveBeenCalledTimes(5);
  });

  test("throttles repeated failed admin logins and locks out", async () => {
    process.env.ADMIN_LOGIN_MAX_ATTEMPTS = "2";
    process.env.ADMIN_LOGIN_LOCK_MS = "60000";
    process.env.ADMIN_LOGIN_WINDOW_MS = "60000";
    const first = result(await handler(event("/api/admin-login", { password: "wrong" }, { "x-forwarded-for": "1.2.3.4" })));
    expect(first.status).toBe(401);
    const second = result(await handler(event("/api/admin-login", { password: "wrong" }, { "x-forwarded-for": "1.2.3.4" })));
    expect([401,429]).toContain(second.status);
    const locked = result(await handler(event("/api/admin-login", { password: "wrong" }, { "x-forwarded-for": "1.2.3.4" })));
    expect(locked.status).toBe(429);
    expect(locked.body.ok).toBe(false);
  });

  test("revokes session on logout and rejects revoked cookie", async () => {
    const login = result(await handler(event("/api/admin-login", { password: "admin-password" })));
    const setCookie = (login.multiValueHeaders["Set-Cookie"] || []).join(";");
    const token = /rsp_admin_session=([^;]+)/.exec(setCookie)?.[1];
    expect(token).toBeTruthy();

    const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const before = result(await handler(event("/api/history-products", { action: "list" }, { cookie: `rsp_admin_session=${token}` })));
    expect(before.status).toBe(200);

    const logout = result(await handler(event("/api/admin-logout", {}, { cookie: `rsp_admin_session=${token}` })));
    expect(logout.status).toBe(200);

    const { __resetSessionStoreForTests } = await import("../shared/session.mjs");
    __resetSessionStoreForTests();
    const after = result(await handler(event("/api/history-products", { action: "list" }, { cookie: `rsp_admin_session=${token}` })));
    expect(after.status).toBe(401);
  });

  test("blocks admin login when the throttle store is unavailable", async () => {
    s3.state.failGet = true;
    const res = result(await handler(event("/api/admin-login", { password: "admin-password" })));
    expect(res.status).toBe(503);
    expect(res.body.ok).toBe(false);
  });

  test("fails closed on logout when revocation cannot be persisted", async () => {
    const login = result(await handler(event("/api/admin-login", { password: "admin-password" })));
    const setCookie = (login.multiValueHeaders["Set-Cookie"] || []).join(";");
    const token = /rsp_admin_session=([^;]+)/.exec(setCookie)?.[1];
    expect(token).toBeTruthy();

    s3.state.failPut = true;
    const logout = result(await handler(event("/api/admin-logout", {}, { cookie: `rsp_admin_session=${token}` })));
    expect(logout.status).toBe(503);

    const history = result(await handler(event("/api/history-products", { action: "list" }, { cookie: `rsp_admin_session=${token}` })));
    expect(history.status).toBe(401);
  });


  test("rejects revoked/invalid sessions", async () => {
    const { verifySessionToken, __resetSessionStoreForTests } = await import("../shared/session.mjs");
    __resetSessionStoreForTests();
    expect(verifySessionToken("bad", "test-secret")).toBeNull();
    expect(verifySessionToken("", "test-secret")).toBeNull();
  });
  test("returns 404 for an unknown route and accepts preflight", async () => {
    const unknown = await handler(event("/api/not-a-route", {}));
    expect(unknown.statusCode).toBe(404);

    const preflight = await handler({ ...event("/api/admin-login", {}), httpMethod: "OPTIONS" });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
    expect(preflight.headers["access-control-allow-origin"]).toBe("https://example.test");
  });

  test("rejects contact submissions from a disallowed origin without CORS access", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({});
    const res = result(await handler(event("/api/submit-enquiry", enquiry(), { origin: "https://evil.test" })));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ ok: false, error: "Origin not allowed." });
    expect(res.headers["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  test("rejects preflight from a disallowed origin without CORS access", async () => {
    const preflight = await handler({
      ...event("/api/submit-enquiry", {}, { origin: "https://evil.test" }),
      httpMethod: "OPTIONS",
    });
    expect(preflight.statusCode).toBe(403);
    expect(preflight.headers["Access-Control-Allow-Origin"]).toBeUndefined();
  });
});

describe("CORS origin handling", () => {
  const reqWithOrigin = (origin) => ({ headers: { get: () => origin } });

  test("echoes an allowed origin", () => {
    expect(corsHeaders(reqWithOrigin("https://example.test"))["Access-Control-Allow-Origin"]).toBe("https://example.test");
    expect(isAllowedOrigin(reqWithOrigin("https://example.test"))).toBe(true);
  });

  test("omits CORS access for a disallowed origin", () => {
    expect(corsHeaders(reqWithOrigin("https://evil.test"))["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(isAllowedOrigin(reqWithOrigin("https://evil.test"))).toBe(false);
  });

  test("keeps the fallback for server calls without an Origin header", () => {
    expect(corsHeaders(reqWithOrigin(""))["Access-Control-Allow-Origin"]).toBe("https://example.test");
    expect(isAllowedOrigin(reqWithOrigin(""))).toBe(true);
  });
});
