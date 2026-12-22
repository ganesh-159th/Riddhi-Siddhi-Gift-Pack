import { test, expect } from "@playwright/test";

// Read-only live smoke for the public CloudFront site (issue #182).
// Never submits the contact form or mutates admin data.

const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 390, height: 844 };
const MAP_EMBED = "**://www.google.com/maps**";

const prepare = async (page, viewport = DESKTOP) => {
  const pageErrors = [];
  const badRequests = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/Content Security Policy/i.test(text)) pageErrors.push(text);
  });
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (url.includes("google.com/maps") || url.includes("googletagmanager.com") || url.includes("google-analytics.com")) return;
    const failure = req.failure();
    if (failure?.errorText === "net::ERR_ABORTED") return;
    const type = req.resourceType();
    if (!["document", "script", "stylesheet", "xhr", "fetch", "image", "font"].includes(type)) return;
    badRequests.push(`${req.method()} ${type} ${url} :: ${failure?.errorText || "failed"}`);
  });

  await page.route(MAP_EMBED, (route) => route.abort());
  await page.addInitScript(() => {
    try {
      localStorage.setItem("rsp-consent", "denied");
      localStorage.setItem("i18nextLng", "en");
    } catch {
      // Sandboxed/cross-origin frames deny localStorage; those frames are
      // outside the site under test.
    }
    window.__opened = [];
    window.open = (url) => {
      window.__opened.push(String(url));
      return null;
    };
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(viewport);
  const response = await page.goto("/", { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  return { response, pageErrors, badRequests };
};

const firstProductCard = (page) =>
  page.getByRole("button", { name: /view details for|विवरण देखें|వివరాలు చూడండి/i }).first();

test.describe("live public smoke", () => {
  test("home loads, nav works, products/modal work, WhatsApp CTA correct", async ({ page }) => {
    const { response, pageErrors, badRequests } = await prepare(page);
    expect(response?.status()).toBe(200);

    await expect(page.locator("#home")).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await nav.getByRole("link", { name: /products|उत्पाद|ఉత్పత్తులు/i }).first().click();
    await expect(page.locator("#products")).toBeInViewport();

    const card = firstProductCard(page);
    await expect(card).toBeVisible({ timeout: 20_000 });
    const name = (await card.locator("h3").innerText()).trim();
    await card.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name })).toBeVisible();
    const next = dialog.getByRole("button", { name: /next image|अगली छवि|తదుపరి చిత్రం/i }).first();
    if (await next.isVisible().catch(() => false)) {
      await next.click();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    const waLinks = page.locator('a[href*="wa.me/919346797060"]');
    const count = await waLinks.count();
    expect(count).toBeGreaterThan(0);
    let sawQuote = false;
    for (let i = 0; i < count; i++) {
      const href = decodeURIComponent((await waLinks.nth(i).getAttribute("href")) || "");
      expect(href).toContain("wa.me/919346797060");
      if (/interested in|enquire about|catalogue|quote/i.test(href)) sawQuote = true;
    }
    expect(sawQuote).toBe(true);

    const navQuote = page.getByRole("link", { name: /whatsapp enquire|व्हाट्सएप पूछताछ|WhatsApp విచారణ/i }).first();
    await expect(navQuote).toBeVisible();
    const navHref = decodeURIComponent((await navQuote.getAttribute("href")) || "");
    expect(navHref).toContain("wa.me/919346797060");

    expect(pageErrors, `page errors:\n${pageErrors.join("\n")}`).toEqual([]);
    expect(badRequests, `failed requests:\n${badRequests.join("\n")}`).toEqual([]);
  });

  test("language switch updates visible copy", async ({ page }) => {
    await prepare(page);
    const toggle = page.getByRole("button", { name: /change language/i });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await page.getByRole("button", { name: /हिंदी|Hindi/i }).click();
    await expect(page.locator("nav").first().getByRole("link", { name: /उत्पाद/i }).first()).toBeVisible();

    await toggle.click();
    await page.getByRole("button", { name: /తెలుగు|Telugu/i }).click();
    await expect(page.locator("nav").first().getByRole("link", { name: /ఉత్పత్తులు/i }).first()).toBeVisible();
  });

  test("mobile layout has no sideways scroll and menu works", async ({ page }) => {
    const { pageErrors, badRequests } = await prepare(page, MOBILE);
    await page.getByRole("button", { name: /open menu|मेनू खोलें|మెను తెరవండి/i }).click();
    const region = page.getByRole("region", { name: "Mobile navigation" });
    await expect(region).toBeVisible();
    await region.getByRole("link", { name: /contact|संपर्क|సంప్రదించండి/i }).first().click();
    await expect(page.locator("#contact")).toBeInViewport();
    await expect(region).toBeHidden();

    const overflow = await page.evaluate(() => {
      const el = document.documentElement;
      return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, diff: el.scrollWidth - el.clientWidth };
    });
    expect(overflow.diff).toBeLessThanOrEqual(2);
    expect(pageErrors, `page errors:\n${pageErrors.join("\n")}`).toEqual([]);
    expect(badRequests, `failed requests:\n${badRequests.join("\n")}`).toEqual([]);
  });

  test("unknown path serves branded 404 page", async ({ page }) => {
    const response = await page.goto("/this-page-does-not-exist-182-smoke", { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: /page not found/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /go to homepage/i })).toBeVisible();
  });
});
