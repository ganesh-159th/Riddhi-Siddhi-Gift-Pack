import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ALLOWED_CONTENT_TYPES, MAX_UPLOAD_BYTES, S3_BUCKET_KEY_RE, keyForUploadId, uniqueKeyFor } from "../../shared/images.mjs";
import { verifyRequestSession } from "../../shared/session.mjs";
import { corsHeaders, isAllowedOrigin, jsonResponse } from "../../shared/http.mjs";

const toParam = (v) => (typeof v === "string" ? v : "");

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  const secret = process.env.JWT_SECRET;
  const bucket = process.env.S3_BUCKET;

  if (!secret) return jsonResponse(req, 500, { ok: false, message: "Server is missing JWT_SECRET. Publishing is disabled until it is set." });
  if (!bucket) return jsonResponse(req, 500, { ok: false, message: "Server is missing S3_BUCKET. Set it in SSM Parameter Store." });
  if (!isAllowedOrigin(req)) return jsonResponse(req, 403, { ok: false, message: "Origin not allowed." });
  if (req.method !== "POST") return jsonResponse(req, 405, { ok: false, message: "Method not allowed" });

  let body;
  try { body = await req.json(); } catch { return jsonResponse(req, 400, { ok: false, message: "Invalid JSON body." }); }
  if (!(await verifyRequestSession(req, body, secret))) return jsonResponse(req, 401, { ok: false, message: "Invalid or expired admin session. Log in again in the admin panel." });

  const productId = toParam(body.productId || body.slug).slice(0, 48);
  const name = toParam(body.name || "photo").slice(0, 60);
  const desiredKey = toParam(body.key);
  const uploadId = toParam(body.uploadId).slice(0, 64);
  const contentLength = Number(body.contentLength) || 0;

  if (!productId || !/^[a-z0-9._-]+$/i.test(productId)) return jsonResponse(req, 400, { ok: false, message: "A product id is required (letters, numbers, dashes)." });

  const contentType = (toParam(body.contentType) || "image/jpeg").toLowerCase().trim();
  if (!ALLOWED_CONTENT_TYPES.includes(contentType)) return jsonResponse(req, 400, { ok: false, message: `Unsupported image type "${contentType}". Use one of: ${ALLOWED_CONTENT_TYPES.join(", ")}.` });
  if (!Number.isFinite(contentLength) || contentLength <= 0) return jsonResponse(req, 400, { ok: false, message: "Could not read the photo's size. Try the upload again." });
  if (contentLength > MAX_UPLOAD_BYTES) return jsonResponse(req, 400, { ok: false, message: "Image is too large. Keep uploads under 15 MB." });

  const taken = new Set(Array.isArray(body.taken) ? body.taken.filter((k) => typeof k === "string") : []);
  const idemKey = uploadId ? keyForUploadId(productId, uploadId) : null;
  const key = idemKey || (desiredKey && S3_BUCKET_KEY_RE.test(desiredKey) && !taken.has(desiredKey) ? desiredKey : uniqueKeyFor(productId, name, taken));
  if (!S3_BUCKET_KEY_RE.test(key)) return jsonResponse(req, 400, { ok: false, message: `Invalid image key: ${key}` });

  const s3 = new S3Client({ region: process.env.AWS_REGION || "ap-south-1" });
  try {
    const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentLength: contentLength, CacheControl: "public, max-age=31536000, immutable" }), { expiresIn: 300 });
    return jsonResponse(req, 200, { ok: true, uploadUrl, key, uploadId: uploadId || null, contentType, expiresIn: 300 });
  } catch (e) {
    return jsonResponse(req, 502, { ok: false, message: "Could not create upload link — " + (e.message || e) });
  }
};
