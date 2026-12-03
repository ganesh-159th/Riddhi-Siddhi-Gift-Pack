import { S3Client, ListObjectsV2Command, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { referencedKeys } from "../../shared/images.mjs";
import { prepareProducts } from "../../shared/schema.mjs";
import { verifyRequestSession } from "../../shared/session.mjs";
import { corsHeaders, isAllowedOrigin, jsonResponse } from "../../shared/http.mjs";
import {
  contentUrl,
  countCommitsForPath,
  encodeProductsBody,
  fetchUserLogin,
  ghHeaders,
  readRepoFile,
} from "../../shared/github.mjs";

const PATH = "public/products.json";

const graceMs = () => {
  const n = Number(process.env.ORPHAN_GRACE_MINUTES);
  return (Number.isFinite(n) && n >= 0 ? n : 30) * 60_000;
};

async function cleanupOrphans({ products, bucket, region }) {
  if (!bucket) return { deleted: 0, report: [] };
  const s3 = new S3Client({ region: region || "ap-south-1" });
  const keep = referencedKeys(products);
  const cutoff = Date.now() - graceMs();
  const candidates = [];
  let token;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "products/", ContinuationToken: token }));
    for (const obj of res.Contents || []) {
      const lastModified = obj.LastModified ? obj.LastModified.getTime() : 0;
      const survivors = keep.has(obj.Key) || lastModified >= cutoff;
      if (!survivors) candidates.push(obj.Key);
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  if (!candidates.length) return { deleted: 0, report: [] };
  for (let i = 0; i < candidates.length; i += 1000) {
    const batch = candidates.slice(i, i + 1000);
    await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: batch.map((Key) => ({ Key })) } }));
  }
  return { deleted: candidates.length, report: candidates };
}

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  const REPO = process.env.GITHUB_REPO;
  const TOKEN = process.env.GITHUB_TOKEN;
  const secret = process.env.JWT_SECRET;
  if (!isAllowedOrigin(req)) return jsonResponse(req, 403, "Origin not allowed.");
  if (req.method !== "POST") return jsonResponse(req, 405, "Method not allowed");
  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, 400, "Invalid JSON body.");
  }
  if (!Array.isArray(body.products)) return jsonResponse(req, 400, 'A "products" array is required.');
  const baseSha = typeof body.baseSha === "string" ? body.baseSha.trim() : "";
  const force = body.force === true;
  const notes = String(body.notes || "").trim().slice(0, 200);
  if (!secret) return jsonResponse(req, 500, "Server is missing JWT_SECRET. Set it in SSM Parameter Store before publishing.");
  if (!(await verifyRequestSession(req, body, secret))) return jsonResponse(req, 401, "Invalid or expired admin session. Log in again in the admin panel.");
  if (!TOKEN || !REPO) return jsonResponse(req, 500, "Server is missing GITHUB_TOKEN / GITHUB_REPO. Set them in SSM Parameter Store.");

  const headers = ghHeaders(TOKEN);
  let current;
  try {
    current = await readRepoFile({ token: TOKEN, repo: REPO, path: PATH });
  } catch (e) {
    return jsonResponse(req, 502, "Could not read current products.json from GitHub: " + String(e?.message || e));
  }

  const currentSha = current ? current.sha : null;
  if (!force && baseSha && baseSha !== (currentSha || "")) {
    const liveProducts = current && current.data && Array.isArray(current.data.products) ? current.data.products : [];
    const liveMeta = (current && current.data && current.data.meta) || null;
    return jsonResponse(req, 409, "products.json changed on the server since you started editing. Load the latest version, or overwrite it with your draft.", {
      conflict: true,
      currentSha: currentSha || null,
      baseSha,
      liveProducts,
      liveMeta,
      updatedBy: (liveMeta && liveMeta.updatedBy) || null,
      updatedAt: (liveMeta && liveMeta.lastUpdated) || null,
    });
  }

  const prepared = prepareProducts(body.products);
  if (prepared.errors) {
    return jsonResponse(req, 400, "products.json was rejected by server-side validation.", {
      errors: prepared.errors.slice(0, 25),
      errorCount: prepared.errors.length,
    });
  }
  const products = prepared.products;

  let version;
  let updatedBy = "Admin";
  try {
    const existing = current && current.data ? current.data.meta : null;
    version = Math.max((await countCommitsForPath({ token: TOKEN, repo: REPO, path: PATH })) + 1, Number(existing && existing.version) + 1 || 1);
    updatedBy = await fetchUserLogin(TOKEN);
  } catch {
    const existing = current && current.data ? current.data.meta : null;
    version = Number(existing && existing.version) > 0 ? Number(existing.version) + 1 : 1;
  }

  const meta = { version, lastUpdated: new Date().toISOString(), updatedBy, source: "admin-panel" };
  const content = encodeProductsBody({ meta, products });
  const commitMessage = notes ? `Publish products: ${notes}` : "Update products via admin panel";

  const putRes = await fetch(contentUrl(REPO, PATH), {
    method: "PUT",
    headers,
    body: JSON.stringify({ message: commitMessage, content, sha: currentSha || undefined, branch: "main" }),
  });

  if (!putRes.ok) {
    const err = (await putRes.text()).slice(0, 300);
    if (putRes.status === 409 || putRes.status === 422) {
      let liveProducts = null, liveMeta = null, liveSha = null;
      try {
        const fresh = await readRepoFile({ token: TOKEN, repo: REPO, path: PATH });
        liveSha = (fresh && fresh.sha) || null;
        liveProducts = fresh && fresh.data && Array.isArray(fresh.data.products) ? fresh.data.products : null;
        liveMeta = (fresh && fresh.data && fresh.data.meta) || null;
      } catch {}
      return jsonResponse(req, 409, "Someone else published products.json a moment before you did. Load the latest version, or overwrite it with your draft.", {
        conflict: true, raced: true, currentSha: liveSha, liveProducts, liveMeta, updatedBy: (liveMeta && liveMeta.updatedBy) || null, updatedAt: (liveMeta && liveMeta.lastUpdated) || null,
      });
    }
    return jsonResponse(req, 502, "GitHub write failed (" + putRes.status + "): " + err);
  }

  let newSha = null;
  try {
    const putBody = await putRes.json();
    newSha = (putBody && putBody.content && putBody.content.sha) || null;
  } catch {}

  let cleanup = { deleted: 0, report: [] };
  try {
    cleanup = await cleanupOrphans({ products, bucket: process.env.S3_BUCKET, region: process.env.AWS_REGION });
  } catch (e) {
    return jsonResponse(req, 200, "Saved to GitHub. Your live site will auto-deploy in a minute.", { version, commit: null, sha: newSha, deletedImages: 0, orphanReport: [], cleanupError: String(e?.message || e) });
  }

  return jsonResponse(req, 200, "Saved to GitHub. Your live site will auto-deploy in a minute.", {
    version, commit: null, sha: newSha, deletedImages: cleanup.deleted, orphanReport: cleanup.report,
  });
};
