const DEFAULT_ALLOWED_ORIGINS = [
  "https://dd4hzdnwrj3px.cloudfront.net",
  "https://riddhisiddhigift.com",
  "https://www.riddhisiddhigift.com",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

export function allowedOrigins() {
  const raw = process.env.ADMIN_ALLOWED_ORIGINS || process.env.ALLOWED_ORIGINS || "";
  const fromEnv = raw
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_ALLOWED_ORIGINS;
}

export function corsHeaders(req, methods = "POST, OPTIONS") {
  const origin = req?.headers?.get?.("origin") || "";
  const allow = allowedOrigins();
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
  if (!origin) return { ...headers, "Access-Control-Allow-Origin": allow[0] };
  if (!allow.includes(origin)) return headers;
  return { ...headers, "Access-Control-Allow-Origin": origin };
}

export function jsonResponse(req, status, body, extra = {}, extraHeaders = {}) {
  let payload = body;
  let headers = extraHeaders;
  if (typeof body === "string") {
    payload = { ok: status < 400, message: body, ...extra };
  } else if (extra && typeof extra === "object" && Object.keys(extraHeaders).length === 0 && !Array.isArray(extra)) {
    // body is object, extra treated as extraHeaders for backward compat? detect: if values look like header strings
    const looksLikeHeaders = Object.values(extra).every((v) => typeof v === "string");
    headers = looksLikeHeaders ? extra : extraHeaders;
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders(req), ...headers },
  });
}

export function parseCookies(req) {
  const header = req?.headers?.get?.("cookie") || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function serializeCookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (opts.MaxAge !== undefined) parts.push(`Max-Age=${opts.MaxAge}`);
  if (opts.Path) parts.push(`Path=${opts.Path}`);
  if (opts.HttpOnly) parts.push("HttpOnly");
  if (opts.Secure) parts.push("Secure");
  if (opts.SameSite) parts.push(`SameSite=${opts.SameSite}`);
  if (opts.Expires) parts.push(`Expires=${opts.Expires.toUTCString()}`);
  return parts.join("; ");
}

export function sessionCookie(req, token, maxAgeSeconds) {
  const origin = req?.headers?.get?.("origin") || "";
  const secure = origin.startsWith("https://") || process.env.NODE_ENV === "production";
  return serializeCookie("rsp_admin_session", token, {
    HttpOnly: true,
    Secure: secure,
    SameSite: "Lax",
    Path: "/",
    MaxAge: maxAgeSeconds,
  });
}

export function clearSessionCookie(req) {
  return sessionCookie(req, "", 0);
}

export function getClientIp(req) {
  return (
    req?.headers?.get?.("cf-connecting-ip") ||
    req?.headers?.get?.("x-forwarded-for")?.split(",")[0]?.trim() ||
    req?.headers?.get?.("x-real-ip") ||
    "unknown"
  );
}


export function isAllowedOrigin(req) {
  const origin = req?.headers?.get?.("origin") || "";
  if (!origin) return true; // non-browser/server calls
  return allowedOrigins().includes(origin);
}
