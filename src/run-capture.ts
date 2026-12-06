import path from "node:path";
import { fileURLToPath } from "node:url";
import { capturePageInBrowser, withBrowser } from "./capture/playwright.js";
import { createRequestBudget, runInventory } from "./discovery/crawler.js";
import { ensureOutputLayout, writeInventoryJson } from "./output/inventory-files.js";
import { writeCaptureReport } from "./output/report.js";
import { productionRuntime, type Runtime } from "./security/dns.js";
import { resolveSafeOutputDir } from "./security/output-path.js";
import { validateTargetUrl } from "./security/url-policy.js";
import type { BlockedRequest, CaptureFailure, CaptureOptions, PageRecord, ViewportPreset } from "./types.js";
import { VIEWPORTS } from "./types.js";
import { parseWordPressExport } from "./wordpress/import.js";
import { normalizeUrlForCrawl, urlId } from "./url/normalize.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function wordpressPages(records: Awaited<ReturnType<typeof parseWordPressExport>>): PageRecord[] {
  return records.map((wp) => ({
    id: urlId(wp.permalink || wp.slug || wp.wpId),
    originalUrl: wp.permalink,
    finalUrl: wp.permalink,
    normalizedUrl: wp.permalink ? normalizeUrlForCrawl(wp.permalink) : wp.slug,
    title: wp.title,
    httpStatus: null,
    redirectChain: [],
    parentUrl: null,
    inNavigation: false,
    discoverySource: "wordpress-export",
    captureStatus: "inventoried",
    errors: [],
    reviewCandidate: wp.reviewCandidate,
    reviewReasons: wp.reviewReasons,
  }));
}

export async function runCapture(
  options: CaptureOptions,
  runtime: Runtime = productionRuntime,
): Promise<void> {
  if (options.maxConcurrent !== 1) {
    throw new Error("v0.1.0 performs one request at a time. maxConcurrent must be 1.");
  }
  const outputDir = await resolveSafeOutputDir(options.outputDir, options.repoRoot || REPO_ROOT);
  const resolved: CaptureOptions = { ...options, outputDir };
  await ensureOutputLayout(outputDir);

  if (resolved.offlineXml) {
    if (!resolved.wordpressExport) {
      throw new Error("--offline-xml requires --wordpress-export");
    }
    const wpPages = await parseWordPressExport(resolved.wordpressExport);
    const pages = wordpressPages(wpPages);
    const assets = wpPages.flatMap((wp) =>
      wp.mediaRefs
        .filter((ref) => ref.url)
        .map((ref) => ({
          id: urlId(ref.url),
          originalUrl: ref.url,
          localFilename: null,
          detectedType: null,
          fileSize: null,
          width: null,
          height: null,
          sha256: null,
          referencingPages: [wp.permalink],
          downloaded: false,
          errors: ["Offline XML inventory does not download assets"],
        })),
    );
    await writeInventoryJson(outputDir, pages, assets, [], [], []);
    await writeCaptureReport(
      outputDir,
      pages,
      assets,
      [],
      ["Offline XML inventory completed with no network access."],
      [],
    );
    return;
  }

  await runtime.assertBoundary();
  const budget = createRequestBudget(resolved);
  const approvedOrigin = await validateTargetUrl(resolved.targetUrl, "capture-run", runtime);
  const inventory = await runInventory(resolved, runtime, budget);
  const pages = [...inventory.pages.values()];
  const assets = [...inventory.assets.values()];
  const blocked: BlockedRequest[] = [...inventory.blocked];
  let failures: CaptureFailure[] = [];

  if (!resolved.inventoryOnly) {
    await withBrowser(runtime, resolved.egressProxy ?? null, async (browser) => {
      for (const page of pages) {
        if (page.captureStatus === "failed" || page.captureStatus === "skipped") continue;
        const result = await capturePageInBrowser(browser, page, resolved, approvedOrigin, runtime);
        failures = failures.concat(result.failures);
        blocked.push(...result.blocked);
        page.captureStatus = result.failures.length === 0 ? "captured" : "failed";
        if (result.seo) {
          const idx = inventory.seo.findIndex((s) => s.pageId === page.id);
          if (idx >= 0) inventory.seo[idx] = result.seo;
          else inventory.seo.push(result.seo);
        }
      }
    });
  }

  await writeInventoryJson(outputDir, pages, assets, inventory.redirects, inventory.seo, blocked);
  await writeCaptureReport(outputDir, pages, assets, failures, inventory.errors, blocked);
}

export function parseViewports(value: string): ViewportPreset[] {
  const v = value.trim().toLowerCase();
  if (v === "all") return Object.keys(VIEWPORTS) as ViewportPreset[];
  const parts = v.split(",").map((p) => p.trim()) as ViewportPreset[];
  for (const p of parts) {
    if (!(p in VIEWPORTS)) {
      throw new Error(`Unknown viewport: ${p}. Use desktop, tablet, mobile, or all.`);
    }
  }
  return parts;
}

export { REPO_ROOT };
