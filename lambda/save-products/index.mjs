// AWS Lambda entry point for the admin + contact API (issue #130, #137).

import { SSMClient, GetParametersCommand } from "@aws-sdk/client-ssm";
import adminLogin from "../handlers/admin-login.mjs";
import adminLogout from "../handlers/admin-logout.mjs";
import historyProducts from "../handlers/history-products.mjs";
import rollbackProducts from "../handlers/rollback-products.mjs";
import presignImage from "../handlers/presign-image.mjs";
import processImage from "../handlers/process-image.mjs";
import saveProducts from "../handlers/save-products.mjs";
import submitEnquiry from "../handlers/submit-enquiry.mjs";
import { corsHeaders } from "../../shared/http.mjs";

const ROUTES = new Map([
  ["/api/admin-login", adminLogin],
  ["/api/admin-logout", adminLogout],
  ["/api/history-products", historyProducts],
  ["/api/rollback-products", rollbackProducts],
  ["/api/presign-image", presignImage],
  ["/api/process-image", processImage],
  ["/api/save-products", saveProducts],
  ["/api/submit-enquiry", submitEnquiry],
]);

const SECRET_NAMES = [
  "GITHUB_TOKEN",
  "GITHUB_REPO",
  "JWT_SECRET",
  "S3_BUCKET",
  "ENQUIRIES_BUCKET",
  "ADMIN_TOKEN",
];

const SECRET_TTL_MS = 5 * 60_000;
const PLACEHOLDER = "REPLACE_ME";
const ssm = new SSMClient({});
let loadedAt = 0;
let loading = null;

async function loadSecrets() {
  const prefix = process.env.SSM_PREFIX;
  if (!prefix) return;
  const names = SECRET_NAMES.map((name) => `${prefix}/${name}`);
  const res = await ssm.send(new GetParametersCommand({ Names: names, WithDecryption: true }));
  for (const param of res.Parameters || []) {
    const key = String(param.Name || "").split("/").pop();
    if (!SECRET_NAMES.includes(key)) continue;
    if (param.Value && param.Value !== PLACEHOLDER) process.env[key] = param.Value;
  }
  loadedAt = Date.now();
}

async function ensureSecrets() {
  if (Date.now() - loadedAt < SECRET_TTL_MS) return;
  if (!loading) loading = loadSecrets().finally(() => (loading = null));
  await loading;
}

function fromApiGateway(event) {
  const method = event.httpMethod || event.requestContext?.http?.method || "POST";
  const raw = event.body || "";
  const text = event.isBase64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw;
  const headers = new Map();
  for (const [key, value] of Object.entries(event.headers || {})) {
    if (value !== undefined) headers.set(key.toLowerCase(), value);
  }
  for (const [key, values] of Object.entries(event.multiValueHeaders || {})) {
    if (Array.isArray(values) && values.length) headers.set(key.toLowerCase(), values.join("; "));
  }
  return {
    method,
    headers,
    json: async () => JSON.parse(text || "{}"),
  };
}

async function toApiGateway(req, res) {
  const headers = {};
  const cookies = [];
  res.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") cookies.push(value);
    else headers[key] = value;
  });
  const out = {
    statusCode: res.status,
    headers,
    body: await res.text(),
    isBase64Encoded: false,
  };
  if (cookies.length) out.multiValueHeaders = { "Set-Cookie": cookies };
  // ensure CORS on every response
  const cors = corsHeaders(req);
  for (const [k, v] of Object.entries(cors)) if (headers[k] === undefined && headers[k.toLowerCase()] === undefined) headers[k] = v;
  return out;
}

const errorResult = (req, status, body) => {
  const headers = corsHeaders(req);
  return { statusCode: status, headers, body: JSON.stringify(body), isBase64Encoded: false };
};

function routeOf(event) {
  if (event.resource && ROUTES.has(event.resource)) return event.resource;
  const parts = String(event.path || "").split("/").filter(Boolean);
  if (!parts.length) return "/api/save-products";
  return "/" + parts.slice(-2).join("/");
}

export const handler = async (event, context = {}) => {
  const startedAt = Date.now();
  const apiRequestId = event.requestContext?.requestId || null;
  const requestId = context.awsRequestId || apiRequestId;
  const correlationId = apiRequestId || requestId;
  const method = event.httpMethod || event.requestContext?.http?.method || "POST";
  const origin = event.headers?.origin || event.headers?.Origin || null;
  const isColdStart = !globalThis.__riddhiWarm;
  globalThis.__riddhiWarm = true;
  const route = routeOf(event);
  const req = fromApiGateway(event);

  const log = (level, msg, extra = {}) =>
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        msg,
        requestId,
        apiRequestId,
        correlationId,
        functionName: process.env.AWS_LAMBDA_FUNCTION_NAME || null,
        functionVersion: process.env.AWS_LAMBDA_FUNCTION_VERSION || null,
        method,
        route,
        origin,
        coldStart: isColdStart,
        ...extra,
      })
    );

  let result;
  try {
    if (route === "/api/csp-report" && method === "POST") {
      const raw = event.body || "";
      const body = event.isBase64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw;
      log("warn", "csp-report", { report: body.slice(0, 8000) });
      result = { statusCode: 204, headers: corsHeaders(req), body: "", isBase64Encoded: false };
    } else {
      const routeHandler = ROUTES.get(route);
      if (!routeHandler) {
        result = errorResult(req, 404, { ok: false, message: "Unknown API route." });
      } else if (method === "OPTIONS") {
        result = await toApiGateway(req, await routeHandler(req));
      } else if (method === "POST") {
        if (route !== "/api/submit-enquiry") await ensureSecrets();
        if (route === "/api/submit-enquiry") await ensureSecrets();
        result = await toApiGateway(req, await routeHandler(req));
      } else {
        result = errorResult(req, 405, { ok: false, message: "Method not allowed." });
      }
    }
  } catch (err) {
    log("error", "unhandled", { error: err?.message || String(err), stack: err?.stack || null });
    result = errorResult(req, 500, { ok: false, message: "Internal server error." });
  }

  log(result.statusCode >= 500 ? "error" : "info", "request", {
    status: result.statusCode,
    durationMs: Date.now() - startedAt,
  });
  return result;
};
