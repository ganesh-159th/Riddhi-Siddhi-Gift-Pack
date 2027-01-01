import { createHash, timingSafeEqual } from "node:crypto";
import { signSession } from "../../shared/session.mjs";
import { clearSessionCookie, corsHeaders, getClientIp, isAllowedOrigin, jsonResponse, sessionCookie } from "../../shared/http.mjs";
import { checkLoginThrottle, clearLoginFailures, recordLoginFailure, ThrottleStoreError } from "../../shared/login-throttle.mjs";

// Admin login (issue #18, #137): verifies password, enforces throttling/lockout,
// returns short-lived signed session in HttpOnly cookie.

const safeEqual = (a, b) => {
  const hab = createHash("sha256").update(String(a)).digest();
  const hbb = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(hab, hbb);
};

export default async (req) => {
  const headers = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!isAllowedOrigin(req)) return jsonResponse(req, 403, { ok: false, message: "Origin not allowed." });
  if (req.method !== "POST") return jsonResponse(req, 405, { ok: false, message: "Method not allowed" });

  const password = (process.env.ADMIN_TOKEN || "").trim();
  const secret = process.env.JWT_SECRET;
  if (!password || !secret) {
    return jsonResponse(req, 500, {
      ok: false,
      message: "Server is missing ADMIN_TOKEN / JWT_SECRET. Set them in SSM Parameter Store.",
    });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, 400, { ok: false, message: "Invalid JSON body." });
  }

  const ip = getClientIp(req);
  const account = "admin";
  try {
    const throttle = await checkLoginThrottle({ ip, account });
    if (!throttle.allowed) {
      const retryAfter = Math.max(1, Math.ceil(throttle.retryAfterMs / 1000));
      return jsonResponse(
        req,
        429,
        { ok: false, message: "Too many failed login attempts. Try again later.", retryAfter },
        { "Retry-After": String(retryAfter) }
      );
    }

    if (!body.password || !safeEqual(body.password, password)) {
      const failure = await recordLoginFailure({ ip, account });
      if (failure.locked) {
        const retryAfter = Math.max(1, Math.ceil(failure.retryAfterMs / 1000));
        return jsonResponse(
          req,
          429,
          { ok: false, message: "Too many failed login attempts. Account temporarily locked.", retryAfter },
          { "Retry-After": String(retryAfter) }
        );
      }
      return jsonResponse(req, 401, { ok: false, message: "Invalid admin password." }, {
        "Set-Cookie": clearSessionCookie(req),
      });
    }

    await clearLoginFailures({ ip, account });
  } catch (e) {
    if (e instanceof ThrottleStoreError) {
      return jsonResponse(req, 503, { ok: false, message: "Login is temporarily unavailable. Try again shortly." });
    }
    throw e;
  }
  const { token, exp } = signSession(secret, process.env.SESSION_TTL_HOURS);
  const maxAge = Math.max(0, Math.floor((exp - Date.now()) / 1000));
  return jsonResponse(
    req,
    200,
    { ok: true, exp, expiresIn: maxAge },
    { "Set-Cookie": sessionCookie(req, token, maxAge) }
  );
};
