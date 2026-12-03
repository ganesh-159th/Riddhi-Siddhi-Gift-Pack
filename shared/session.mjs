import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { parseCookies } from "./http.mjs";

// Admin session tokens (issue #18, #137). Stateless HMAC-SHA256 signed token
// carrying jti for server-side revocation. Secret lives only in backend env.
//
// Format: base64url(JSON { sub, jti, iat, exp }).base64url(hmac)

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const fromB64url = (s) => Buffer.from(s, "base64url");

const REVOCATION_KEY = "admin/revoked-sessions.json";
const revocationCache = { loadedAt: 0, data: { revoked: {} } };
const REVOCATION_TTL_MS = 30_000;

const now = () => Date.now();

function ttlHours() {
  const n = Number(process.env.SESSION_TTL_HOURS);
  return Number.isFinite(n) && n > 0 ? n : 2; // short default per #137
}

function revocationBucket() {
  return process.env.ENQUIRIES_BUCKET || process.env.S3_BUCKET || "";
}

async function loadRevocations() {
  const bucket = revocationBucket();
  if (!bucket) return revocationCache.data;
  if (now() - revocationCache.loadedAt < REVOCATION_TTL_MS) return revocationCache.data;
  try {
    const s3 = new S3Client({ region: process.env.AWS_REGION || "ap-south-1" });
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: REVOCATION_KEY }));
    const text = await res.Body.transformToString();
    const data = JSON.parse(text);
    if (data && typeof data === "object") {
      revocationCache.data = { revoked: data.revoked && typeof data.revoked === "object" ? data.revoked : {} };
    }
  } catch {
    // keep in-memory cache when durable store unavailable
  }
  revocationCache.loadedAt = now();
  return revocationCache.data;
}

async function saveRevocations(data) {
  const bucket = revocationBucket();
  if (!bucket) {
    revocationCache.data = data;
    revocationCache.loadedAt = now();
    return;
  }
  revocationCache.data = data;
  revocationCache.loadedAt = now();
  try {
    const s3 = new S3Client({ region: process.env.AWS_REGION || "ap-south-1" });
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: REVOCATION_KEY, Body: JSON.stringify(data), ContentType: "application/json" }));
  } catch {
    // in-memory fallback
  }
}

function pruneRevocations(data) {
  const revoked = data.revoked || {};
  const t = now();
  for (const [jti, exp] of Object.entries(revoked)) {
    if (!Number.isFinite(exp) || exp < t) delete revoked[jti];
  }
  data.revoked = revoked;
  return data;
}

export function signSession(secret, ttlHoursOverride) {
  if (!secret) throw new Error("JWT_SECRET is required");
  const iat = now();
  const hours = Number.isFinite(Number(ttlHoursOverride)) && Number(ttlHoursOverride) > 0 ? Number(ttlHoursOverride) : ttlHours();
  const exp = iat + hours * 3600_000;
  const jti = randomUUID();
  const payload = b64url(JSON.stringify({ sub: "admin", jti, iat, exp }));
  const sig = b64url(createHmac("sha256", secret).update(payload).digest());
  return { token: `${payload}.${sig}`, exp, jti };
}

export function verifySessionToken(token, secret) {
  if (!secret || !token || typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  let given;
  try {
    given = fromB64url(sig);
  } catch {
    return null;
  }
  const expected = createHmac("sha256", secret).update(payload).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let data;
  try {
    data = JSON.parse(fromB64url(payload).toString("utf8"));
  } catch {
    return null;
  }
  if (data.sub !== "admin" || !Number.isFinite(data.exp) || data.exp < now()) return null;
  if (!data.jti || typeof data.jti !== "string") return null;
  return data;
}

export async function isRevoked(jti) {
  if (!jti) return true;
  const data = await loadRevocations();
  const exp = data.revoked?.[jti];
  return Number.isFinite(exp) && exp >= now();
}

export async function revokeSession(jti, exp) {
  if (!jti) return;
  const data = pruneRevocations(await loadRevocations());
  data.revoked[jti] = Number.isFinite(exp) ? exp : now() + ttlHours() * 3600_000;
  await saveRevocations(data);
}

export async function verifySession(token, secret) {
  const data = verifySessionToken(token, secret);
  if (!data) return null;
  if (await isRevoked(data.jti)) return null;
  return data;
}


export function __resetSessionStoreForTests() {
  revocationCache.loadedAt = 0;
  revocationCache.data = { revoked: {} };
}

export async function verifyRequestSession(req, body, secret) {
  const cookieToken = parseCookies(req).rsp_admin_session;
  const bodyToken = body && typeof body.token === "string" ? body.token : null;
  const token = cookieToken || bodyToken;
  return verifySession(token, secret);
}
