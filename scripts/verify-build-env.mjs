import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const normalizeBase = (value) => String(value || "").trim().replace(/\/+$/, "");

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
