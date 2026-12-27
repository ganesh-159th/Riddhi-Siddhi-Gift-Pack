import { revokeSession, verifyRequestSession, SessionStoreError } from "../../shared/session.mjs";
import { clearSessionCookie, corsHeaders, isAllowedOrigin, jsonResponse } from "../../shared/http.mjs";

export default async (req) => {
  const headers = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!isAllowedOrigin(req)) return jsonResponse(req, 403, { ok: false, message: "Origin not allowed." });
  if (req.method !== "POST") return jsonResponse(req, 405, { ok: false, message: "Method not allowed" });

  const secret = process.env.JWT_SECRET;
  let body = {};
  try {
    body = await req.json();
  } catch {}

  if (secret) {
    const session = await verifyRequestSession(req, body, secret);
    if (session?.jti) {
      try {
        await revokeSession(session.jti, session.exp);
      } catch (e) {
        if (e instanceof SessionStoreError) {
          return jsonResponse(req, 503, { ok: false, message: "Session revocation is temporarily unavailable. Try logging out again." });
        }
        throw e;
      }
    }
  }

  return jsonResponse(req, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(req) });
};
