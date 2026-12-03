import { verifyRequestSession } from "../../shared/session.mjs";
import { corsHeaders, isAllowedOrigin, jsonResponse } from "../../shared/http.mjs";
import { ghHeaders, readRepoFile } from "../../shared/github.mjs";

const PATH = "public/products.json";

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (!isAllowedOrigin(req)) return jsonResponse(req, 403, "Origin not allowed.");
  if (req.method !== "POST") return jsonResponse(req, 405, "Method not allowed");

  const REPO = process.env.GITHUB_REPO;
  const TOKEN = process.env.GITHUB_TOKEN;
  const secret = process.env.JWT_SECRET;

  let body;
  try { body = await req.json(); } catch { return jsonResponse(req, 400, "Invalid JSON body."); }

  if (!secret) return jsonResponse(req, 500, "Server is missing JWT_SECRET.");
  if (!(await verifyRequestSession(req, body, secret))) return jsonResponse(req, 401, "Invalid or expired admin session. Log in again in the admin panel.");
  if (!TOKEN || !REPO) return jsonResponse(req, 500, "Server is missing GITHUB_TOKEN / GITHUB_REPO. Set them in SSM Parameter Store.");

  const headers = ghHeaders(TOKEN);
  const action = body.action || "list";

  if (action === "list") {
    const res = await fetch(`https://api.github.com/repos/${REPO}/commits?path=${encodeURIComponent(PATH)}&per_page=100`, { headers });
    if (!res.ok) return jsonResponse(req, 502, "Could not read product history from GitHub (" + res.status + ").");
    const commits = await res.json();
    const revisions = (Array.isArray(commits) ? commits : []).map((c) => {
      const author = c.commit && c.commit.author ? c.commit.author : {};
      return { sha: c.sha, short: String(c.sha || "").slice(0, 7), message: (c.commit && c.commit.message) || "", author: author.name || "", email: author.email || "", date: author.date || "", url: c.html_url || "" };
    });
    return jsonResponse(req, 200, "ok", { revisions });
  }

  if (action === "current") {
    const file = await readRepoFile({ token: TOKEN, repo: REPO, path: PATH });
    if (!file) return jsonResponse(req, 404, "No products.json found on the default branch yet.");
    if (!file.data || !Array.isArray(file.data.products)) return jsonResponse(req, 502, "products.json on the default branch is not valid JSON.");
    return jsonResponse(req, 200, "ok", { sha: file.sha, products: file.data.products, meta: file.data.meta || null });
  }

  if (action === "get") {
    const sha = String(body.sha || "");
    if (!sha) return jsonResponse(req, 400, 'A "sha" is required when action is "get".');
    const file = await readRepoFile({ token: TOKEN, repo: REPO, path: PATH, ref: sha });
    if (!file) return jsonResponse(req, 404, "No products.json found at that revision.");
    if (!file.data) return jsonResponse(req, 502, "products.json at that revision is not valid JSON.");
    return jsonResponse(req, 200, "ok", { content: file.data });
  }

  return jsonResponse(req, 400, 'Unknown action "' + action + '".');
};
