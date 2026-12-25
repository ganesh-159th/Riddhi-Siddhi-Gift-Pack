import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const normalizeBase = (value) => String(value || "").trim().replace(/\/+$/, "");

// High-confidence credential shapes that must never end up in the browser
// bundle. Only well-known, unambiguous prefixes are matched so normal hashed
// asset/identifiers cannot trip the gate. Issue #136.
const SECRET_PATTERNS = [
  { name: "GitHub token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { name: "GitHub fine-grained PAT", pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: "AWS access key ID", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "private key block", pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
];

export function findSecretMaterial(text) {
  return SECRET_PATTERNS.filter(({ pattern }) => pattern.test(String(text))).map(({ name }) => name);
}

const PLACEHOLDER_PATTERNS = [
  { name: "GA4 placeholder ID", pattern: /G-X{6,}/ },
  { name: "Meta Pixel placeholder ID", pattern: /["']123456789["']/ },
  { name: "REPLACE_ME placeholder", pattern: /\bREPLACE_ME\b/ },
];

export function findPlaceholderIds(text) {
  return PLACEHOLDER_PATTERNS.filter(({ pattern }) => pattern.test(String(text))).map(({ name }) => name);
}

function entryAsset(distDir, htmlFile) {
  const htmlPath = join(distDir, htmlFile);
  if (!existsSync(htmlPath)) throw new Error(`Missing build artifact: ${htmlPath}`);
  const html = readFileSync(htmlPath, "utf8");
  const match = html.match(/src="[^"]*\/assets\/([^"]+\.js)"/);
  if (!match) throw new Error(`No JS entry found in ${htmlFile}`);
  return join(distDir, "assets", match[1]);
}

export function verifyBuildEnv({ distDir = join(ROOT, "dist"), apiUrl = process.env.VITE_AWS_API_URL } = {}) {
  const base = normalizeBase(apiUrl);
  const errors = [];

  if (!base) errors.push("VITE_AWS_API_URL is empty.");
  if (base && !base.startsWith("https://")) errors.push("VITE_AWS_API_URL must be an HTTPS URL.");
  if (base.endsWith("/api") || base.endsWith("/api/")) {
    errors.push("VITE_AWS_API_URL must be the API Gateway stage base without /api.");
  }
  if (errors.length) throw new Error(errors.join(" "));

  const assetsDir = join(distDir, "assets");
  if (!existsSync(assetsDir)) throw new Error(`Missing build assets: ${assetsDir}`);

  const mainPath = entryAsset(distDir, "index.html");
  const adminPath = entryAsset(distDir, "admin.html");
  const main = readFileSync(mainPath, "utf8");
  const admin = readFileSync(adminPath, "utf8");

  if (!main.includes(base)) errors.push(`Landing bundle does not contain ${base}.`);
  if (!main.includes("/api/submit-enquiry")) errors.push("Landing bundle is missing /api/submit-enquiry.");
  if (!admin.includes(base)) errors.push(`Admin bundle does not contain ${base}.`);
  if (!admin.includes("/api/")) errors.push("Admin bundle is missing the /api route prefix.");

  const bundles = readdirSync(assetsDir)
    .filter((file) => file.endsWith(".js"))
    .map((file) => readFileSync(join(assetsDir, file), "utf8"));

  // Fail the build if any credential shape leaked into the public artifacts.
  for (const [label, text] of [
    ["index.html", main],
    ["admin.html", admin],
    ...bundles.map((code, i) => [`assets bundle #${i + 1}`, code]),
  ]) {
    const found = findSecretMaterial(text);
    if (found.length) errors.push(`Secret material (${found.join(", ")}) found in ${label}.`);
    const placeholders = findPlaceholderIds(text);
    if (placeholders.length) errors.push(`Placeholder config (${placeholders.join(", ")}) found in ${label}.`);
  }

  if (bundles.some((code) => code.includes("/.netlify/functions/submit-enquiry"))) {
    errors.push("Bundle still contains the retired Netlify contact endpoint.");
  }
  if (main.includes('"/api/submit-enquiry"') || main.includes("'/api/submit-enquiry'")) {
    errors.push("Landing bundle contains a same-origin /api/submit-enquiry fallback.");
  }

  if (errors.length) throw new Error(errors.join(" "));
  return base;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (invokedDirectly) {
  try {
    const base = verifyBuildEnv();
    console.log(`OK: dist bundles use ${base}`);
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
