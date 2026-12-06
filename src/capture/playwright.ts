import path from "node:path";
import { chromium, type Browser, type BrowserContext, type LaunchOptions } from "playwright";
import { headerValue, performPinnedRequest } from "../http/pinned-request.js";
import { requestThroughProxy } from "../http/proxy-client.js";
import { BROWSER_REQUESTS_PER_PAGE, PROXY_MAX_BODY_BYTES } from "../limits.js";
import { extractLinks, extractSeo } from "../parse/html-inventory.js";
import type { Runtime } from "../security/dns.js";
import { assertEgressProxy } from "../security/isolation.js";
import { safeJoinOutput, safeMkdir, safeWriteFile } from "../security/output-path.js";
import {
  assertNoCredentials,
  assertSupportedPort,
  isApprovedAssetUrl,
  isBlockedPath,
  pinDestination,
} from "../security/url-policy.js";
import type { BlockedRequest, CaptureFailure, CaptureOptions, PageRecord, SeoRecord, ViewportPreset } from "../types.js";
import { VIEWPORTS } from "../types.js";

export const CHROMIUM_HARDENING_ARGS = [
  "--disable-quic",
  "--disable-features=WebRTC,WebRtcHideLocalIpsWithMdns",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-sync",
  "--disable-extensions",
  "--no-first-run",
  "--disable-client-side-phishing-detection",
  "--disable-notifications",
];

const BROWSER_INIT_SCRIPT = `(() => {
  document.addEventListener("submit", (event) => event.preventDefault(), true);
  const formProto = HTMLFormElement.prototype;
  formProto.submit = function () {};
  if (typeof formProto.requestSubmit === "function") formProto.requestSubmit = function () {};
  window.open = () => null;
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    try {
      Object.defineProperty(window, name, { configurable: false, writable: false, value: undefined });
    } catch { /* ignore */ }
  }
})();`;

export function browserLaunchOptions(egressProxy: string | null): LaunchOptions {
  const args = [...CHROMIUM_HARDENING_ARGS];
  const options: LaunchOptions = {
    headless: true,
    chromiumSandbox: true,
    args,
  };
  if (egressProxy) {
    args.push("--host-resolver-rules=MAP * ~NOTFOUND");
    options.proxy = { server: egressProxy };
  }
  return options;
}

export interface BrowserCapturePageResult {
  renderedHtmlPath: string | null;
  seo: SeoRecord | null;
  failures: CaptureFailure[];
  screenshotPaths: Partial<Record<ViewportPreset, string>>;
  blocked: BlockedRequest[];
}

function fulfillHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || key === "transfer-encoding" || key === "content-length") continue;
    out[key] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

async function browserRequestAllowed(
  rawUrl: string,
  method: string,
  approvedOrigin: URL,
  allowAssetOrigins: readonly string[],
  runtime: Runtime,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (method !== "GET" && method !== "HEAD") {
    return { ok: false, reason: `HTTP method blocked: ${method}` };
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: `Scheme blocked: ${url.protocol}` };
  }
  try {
    assertNoCredentials(url);
    if (!runtime.directConnect) assertSupportedPort(url);
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (isBlockedPath(url)) {
    return { ok: false, reason: "Administrative or authentication path" };
  }
  if (!isApprovedAssetUrl(url, approvedOrigin, allowAssetOrigins)) {
    return { ok: false, reason: "Destination outside the approved site" };
  }
  try {
    await pinDestination(url, "browser-request", runtime);
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true };
}

export async function withBrowser<T>(
  runtime: Runtime,
  egressProxy: string | null,
  fn: (browser: Browser) => Promise<T>,
): Promise<T> {
  await runtime.assertBoundary();
  const proxy = runtime.directConnect ? null : egressProxy;
  if (!runtime.directConnect) {
    if (!proxy) throw new Error("Browser capture requires the isolated egress proxy.");
    assertEgressProxy(proxy);
  }
  const browser = await chromium.launch(browserLaunchOptions(proxy));
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

export async function createCaptureContext(
  browser: Browser,
  approvedOrigin: URL,
  allowAssetOrigins: readonly string[],
  runtime: Runtime,
  blocked: BlockedRequest[],
  egressProxy: string | null,
  timeoutMs = 30_000,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ignoreHTTPSErrors: false,
    javaScriptEnabled: true,
    bypassCSP: false,
    acceptDownloads: false,
    serviceWorkers: "block",
  });
  let browserRequests = 0;
  await context.addInitScript(BROWSER_INIT_SCRIPT);
  await context.routeWebSocket(/.*/, (ws) => {
    blocked.push({
      url: ws.url(),
      method: "WEBSOCKET",
      reason: "WebSockets are disabled in v0.1.0",
      phase: "browser",
    });
    void ws.close();
  });
  await context.route("**/*", async (route) => {
    const req = route.request();
    browserRequests += 1;
    if (browserRequests > BROWSER_REQUESTS_PER_PAGE) {
      blocked.push({
        url: req.url(),
        method: req.method(),
        reason: "Per-page browser request limit",
        phase: "browser",
      });
      await route.abort("blockedbyclient");
      return;
    }
    const resourceType = req.resourceType();
    if (resourceType === "websocket" || resourceType === "eventsource") {
      blocked.push({
        url: req.url(),
        method: req.method(),
        reason: `${resourceType} blocked`,
        phase: "browser",
      });
      await route.abort("blockedbyclient");
      return;
    }
    const decision = await browserRequestAllowed(
      req.url(),
      req.method(),
      approvedOrigin,
      allowAssetOrigins,
      runtime,
    );
    if (!decision.ok) {
      blocked.push({ url: req.url(), method: req.method(), reason: decision.reason, phase: "browser" });
      await route.abort("blockedbyclient");
      return;
    }
    // Chromium does not open this socket. Node fetches one hop through the
    // pinned connection or the egress proxy, then fulfills the route.
    try {
      const target = new URL(req.url());
      const method = req.method() === "HEAD" ? "HEAD" : "GET";
      if (!runtime.directConnect && !egressProxy) {
        throw new Error("Browser capture requires the isolated egress proxy.");
      }
      const upstream = runtime.directConnect
        ? await performPinnedRequest({
            url: target,
            method,
            pinned: await pinDestination(target, "browser-request", runtime),
            timeoutMs,
            maxBytes: PROXY_MAX_BODY_BYTES,
          })
        : await requestThroughProxy({
            target,
            proxy: new URL(egressProxy ?? ""),
            method,
            timeoutMs,
            maxBytes: PROXY_MAX_BODY_BYTES,
          });
      if (upstream.status >= 300 && upstream.status < 400) {
        const location = headerValue(upstream.headers, "location");
        if (location) {
          const next = new URL(location, target);
          const redirectDecision = await browserRequestAllowed(
            next.href,
            "GET",
            approvedOrigin,
            allowAssetOrigins,
            runtime,
          );
          if (!redirectDecision.ok) {
            blocked.push({
              url: next.href,
              method: "GET",
              reason: redirectDecision.reason,
              phase: "browser",
            });
            await route.abort("blockedbyclient");
            return;
          }
        }
      }
      await route.fulfill({
        status: upstream.status,
        headers: fulfillHeaders(upstream.headers),
        body: upstream.body,
      });
    } catch (err: unknown) {
      blocked.push({
        url: req.url(),
        method: req.method(),
        reason: err instanceof Error ? err.message : "Browser request failed",
        phase: "browser",
      });
      await route.abort("failed");
    }
  });
  return context;
}

export async function capturePageInBrowser(
  browser: Browser,
  pageRecord: PageRecord,
  options: CaptureOptions,
  approvedOrigin: URL,
  runtime: Runtime,
): Promise<BrowserCapturePageResult> {
  const failures: CaptureFailure[] = [];
  const blocked: BlockedRequest[] = [];
  const screenshotPaths: Partial<Record<ViewportPreset, string>> = {};
  let renderedHtmlPath: string | null = null;
  let seo: SeoRecord | null = null;

  const context = await createCaptureContext(
    browser,
    approvedOrigin,
    options.allowAssetOrigins ?? [],
    runtime,
    blocked,
    options.egressProxy ?? null,
    options.timeoutMs,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(options.timeoutMs);

  try {
    const response = await page.goto(pageRecord.originalUrl, {
      waitUntil: "load",
      timeout: options.timeoutMs,
    });
    pageRecord.httpStatus = response?.status() ?? null;
    pageRecord.finalUrl = page.url();
    const html = await page.content();
    const renderedName = `${pageRecord.id}.html.txt`;
    const renderedPath = safeJoinOutput(options.outputDir, "rendered-pages", renderedName);
    await safeWriteFile(renderedPath, html, options.outputDir);
    renderedHtmlPath = path.join("rendered-pages", renderedName);
    seo = extractSeo(html, pageRecord.id, pageRecord.finalUrl);

    for (const vp of options.viewports) {
      const config = VIEWPORTS[vp];
      await page.setViewportSize({ width: config.width, height: config.height });
      const shotName = `${pageRecord.id}.png`;
      const shotPath = safeJoinOutput(options.outputDir, "screenshots", config.name, shotName);
      try {
        await safeMkdir(path.dirname(shotPath), options.outputDir);
        const png = await page.screenshot({ fullPage: true, type: "png" });
        if (
          png.length < 8 ||
          png[0] !== 0x89 ||
          png[1] !== 0x50 ||
          png[2] !== 0x4e ||
          png[3] !== 0x47
        ) {
          throw new Error("Screenshot was not a PNG");
        }
        await safeWriteFile(shotPath, png, options.outputDir);
        screenshotPaths[vp] = path.join("screenshots", config.name, shotName);
      } catch (err: unknown) {
        failures.push({
          pageId: pageRecord.id,
          url: pageRecord.finalUrl,
          viewport: vp,
          phase: "screenshot",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    extractLinks(html, pageRecord.finalUrl, approvedOrigin);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    failures.push({
      pageId: pageRecord.id,
      url: pageRecord.originalUrl,
      viewport: null,
      phase: "navigation",
      message,
    });
    pageRecord.errors.push(message);
  } finally {
    await context.close();
  }

  return { renderedHtmlPath, seo, failures, screenshotPaths, blocked };
}
