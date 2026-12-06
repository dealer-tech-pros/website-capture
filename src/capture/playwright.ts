import fs from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { extractLinks, extractSeo } from "../parse/html-inventory.js";
import { requireBrowserIsolation } from "../security/isolation.js";
import { isSameOrigin, validateTargetUrl } from "../security/url-policy.js";
import { safeJoinOutput, safeWriteFile } from "../security/output-path.js";
import type { CaptureFailure, CaptureOptions, PageRecord, SeoRecord, ViewportPreset } from "../types.js";
import { VIEWPORTS } from "../types.js";
import { urlId } from "../url/normalize.js";
import { resolveAndValidateHostname } from "../security/dns.js";

export interface BrowserCapturePageResult {
  renderedHtmlPath: string | null;
  seo: SeoRecord | null;
  failures: CaptureFailure[];
  screenshotPaths: Partial<Record<ViewportPreset, string>>;
}

async function assertApprovedRequest(url: string, approvedOrigin: URL): Promise<boolean> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (!isSameOrigin(parsed, approvedOrigin)) {
      return false;
    }
    await resolveAndValidateHostname(parsed.hostname, "browser-request");
    return true;
  } catch {
    return false;
  }
}

export async function withBrowser<T>(
  fn: (browser: Browser) => Promise<T>,
): Promise<T> {
  requireBrowserIsolation();
  const testUnsafe = process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER === "1";
  const browser = await chromium.launch({
    headless: true,
    // Production captures keep Chromium sandbox enabled; test override may disable
    // sandbox so local fixture servers (127.0.0.1) work in CI/dev environments.
    chromiumSandbox: !testUnsafe,
  });
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

export async function capturePageInBrowser(
  browser: Browser,
  pageRecord: PageRecord,
  options: CaptureOptions,
  approvedOrigin: URL,
): Promise<BrowserCapturePageResult> {
  const failures: CaptureFailure[] = [];
  const screenshotPaths: Partial<Record<ViewportPreset, string>> = {};
  let renderedHtmlPath: string | null = null;
  let seo: SeoRecord | null = null;

  const context = await browser.newContext({
    ignoreHTTPSErrors: false,
    javaScriptEnabled: true,
    bypassCSP: false,
  });

  await context.addInitScript(`
    window.open = () => null;
    document.addEventListener("submit", (event) => { event.preventDefault(); }, true);
  `);

  await context.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      await route.abort("blockedbyclient");
      return;
    }
    const ok = await assertApprovedRequest(req.url(), approvedOrigin);
    if (!ok) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  page.setDefaultTimeout(options.timeoutMs);

  try {
    await validateTargetUrl(pageRecord.originalUrl, "browser-navigation");
    const response = await page.goto(pageRecord.originalUrl, {
      waitUntil: "load",
      timeout: options.timeoutMs,
    });

    pageRecord.httpStatus = response?.status() ?? null;
    pageRecord.finalUrl = page.url();

    const html = await page.content();
    const pageId = pageRecord.id;
    const renderedName = `${pageId}.html.txt`;
    const renderedPath = safeJoinOutput(options.outputDir, "rendered-pages", renderedName);
    await safeWriteFile(renderedPath, html, options.outputDir);
    renderedHtmlPath = path.join("rendered-pages", renderedName);

    seo = extractSeo(html, pageId, pageRecord.finalUrl);

    for (const vp of options.viewports) {
      const config = VIEWPORTS[vp];
      await page.setViewportSize({ width: config.width, height: config.height });
      const shotName = `${pageId}.png`;
      const shotPath = safeJoinOutput(
        options.outputDir,
        "screenshots",
        config.name,
        shotName,
      );
      try {
        await fs.mkdir(path.dirname(shotPath), { recursive: true });
        await page.screenshot({ path: shotPath, fullPage: true, type: "png" });
        screenshotPaths[vp] = path.join("screenshots", config.name, shotName);
      } catch (err: unknown) {
        failures.push({
          pageId,
          url: pageRecord.finalUrl,
          viewport: vp,
          phase: "screenshot",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Reference extraction for inventory alignment
    extractLinks(html, pageRecord.finalUrl, approvedOrigin);
  } catch (err: unknown) {
    failures.push({
      pageId: pageRecord.id,
      url: pageRecord.originalUrl,
      viewport: null,
      phase: "navigation",
      message: err instanceof Error ? err.message : String(err),
    });
    pageRecord.errors.push(failures[failures.length - 1]?.message ?? "capture failed");
  } finally {
    await context.close();
  }

  return { renderedHtmlPath, seo, failures, screenshotPaths };
}

export function pageIdFromUrl(normalized: string): string {
  return urlId(normalized);
}