const site = (process.env.SITE_URL || "https://dd4hzdnwrj3px.cloudfront.net").replace(/\/+$/, "");
const targets = [
  { path: "/index.html", expect: "no-store" },
  { path: "/admin.html", expect: "no-store" },
  { path: "/products.json", expect: "no-store" },
  { path: "/sitemap.xml", expect: null },
  { path: "/robots.txt", expect: null },
  { path: "/404.html", expect: null },
];

const fetchHead = async (url) => {
  const res = await fetch(url, { method: "GET", redirect: "manual" });
  const body = await res.arrayBuffer(); // consume to avoid warnings
  void body;
  return { status: res.status, cache: res.headers.get("cache-control") || "", type: res.headers.get("content-type") || "" };
};

let failed = false;
for (const t of targets) {
  const r = await fetchHead(site + t.path);
  const okCache = t.expect ? r.cache.toLowerCase().includes(t.expect) : true;
  const okStatus = r.status === 200;
  console.log(`${r.status}\t${r.cache || "-"}\t${t.path}`);
  if (!okStatus || !okCache) {
    console.error(`FAIL: ${t.path} expected status 200${t.expect ? ` and cache-control containing ${t.expect}` : ""}`);
    failed = true;
  }
}

// Check a live product image is cached (images/* immutable, products/* CDN-cached).
let img = null;
try {
  const data = await (await fetch(site + "/products.json")).json();
  img = data?.products?.[0]?.image || null;
} catch {
  img = null;
}
if (img) {
  const url = img.startsWith("http") ? img : site + (img.startsWith("/") ? "" : "/") + img;
  const r = await fetchHead(url);
  console.log(`${r.status}\t${r.cache || "-"}\t${url}`);
  if (r.status !== 200 || !/max-age=\d+/i.test(r.cache)) {
    console.error("FAIL: live product image not cacheable");
    failed = true;
  }
} else {
  console.log("SKIP\t(no product image found in products.json)");
}

if (failed) process.exit(1);
console.log("OK: live headers look correct");
