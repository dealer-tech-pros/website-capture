import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInventory } from "./discovery/crawler.js";
import { capturePageInBrowser, withBrowser } from "./capture/playwright.js";
import { ensureOutputLayout, writeInventoryJson } from "./output/inventory-files.js";
import { writeCaptureReport } from "./output/report.js";
import { resolveSafeOutputDir } from "./security/output-path.js";
import { validateTargetUrl } from "./security/url-policy.js";
import type { CaptureFailure, CaptureOptions, ViewportPreset } from "./types.js";
import { VIEWPORTS } from "./types.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function runCapture(options: CaptureOptions): Promise<void> {
  const outputDir = await resolveSafeOutputDir(options.outputDir, options.repoRoot || REPO_ROOT);
  const resolvedOptions: CaptureOptions = { ...options, outputDir };

  await ensureOutputLayout(outputDir);

  const approvedOrigin = await validateTargetUrl(resolvedOptions.targetUrl, "capture-run");
  const inventory = await runInventory(resolvedOptions);

  const pages = [...inventory.pages.values()];
  const assets = [...inventory.assets.values()];
  let failures: CaptureFailure[] = [];

  if (!resolvedOptions.inventoryOnly) {
    await withBrowser(async (browser) => {
      for (const page of pages) {
        if (page.captureStatus === "failed" || page.captureStatus === "skipped") {
          continue;
        }
        if (resolvedOptions.requestIntervalMs > 0) {
          await new Promise((r) => setTimeout(r, resolvedOptions.requestIntervalMs));
        }
        const result = await capturePageInBrowser(
          browser,
          page,
          resolvedOptions,
          approvedOrigin,
        );
        failures = failures.concat(result.failures);
        if (result.failures.length === 0) {
          page.captureStatus = "captured";
        } else {
          page.captureStatus = "failed";
        }
        if (result.seo) {
          const idx = inventory.seo.findIndex((s) => s.pageId === page.id);
          if (idx >= 0) {
            inventory.seo[idx] = result.seo;
          } else {
            inventory.seo.push(result.seo);
          }
        }
      }
    });
  }

  await writeInventoryJson(
    outputDir,
    pages,
    assets,
    inventory.redirects,
    inventory.seo,
  );

  await writeCaptureReport(outputDir, pages, assets, failures, inventory.errors);
}

export function parseViewports(value: string): ViewportPreset[] {
  const v = value.trim().toLowerCase();
  if (v === "all") {
    return Object.keys(VIEWPORTS) as ViewportPreset[];
  }
  const parts = v.split(",").map((p) => p.trim()) as ViewportPreset[];
  for (const p of parts) {
    if (!(p in VIEWPORTS)) {
      throw new Error(`Unknown viewport: ${p}. Use desktop, tablet, mobile, or all.`);
    }
  }
  return parts;
}

export { REPO_ROOT };