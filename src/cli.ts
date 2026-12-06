#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseViewports, REPO_ROOT, runCapture } from "./run-capture.js";
import type { CaptureOptions, ViewportPreset } from "./types.js";
import { VIEWPORTS } from "./types.js";

const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };

interface CliOptions {
  output: string;
  inventoryOnly?: boolean;
  wordpressExport?: string;
  allowPages?: string;
  pageLimit: string;
  maxDepth: string;
  timeout: string;
  requestInterval: string;
  viewport: string;
  maxResponseBytes: string;
  maxAssetBytes: string;
}

const program = new Command();

program
  .name("website-capture")
  .description(
    "Capture public websites for clean reconstruction and migration to static site frameworks.",
  )
  .version(pkg.version)
  .argument("<url>", "Target website URL (https://example.test/)")
  .requiredOption("-o, --output <dir>", "Output directory (must be outside this repository)")
  .option("--inventory-only", "Discover and inventory without browser capture", false)
  .option("--wordpress-export <path>", "Optional WordPress WXR XML export path")
  .option("--allow-pages <urls>", "Comma-separated page URL allowlist")
  .option("--page-limit <n>", "Maximum pages to crawl", "50")
  .option("--max-depth <n>", "Maximum crawl depth from seed", "3")
  .option("--timeout <ms>", "Per-request / navigation timeout in ms", "30000")
  .option("--request-interval <ms>", "Minimum delay between HTTP requests in ms", "500")
  .option(
    "--viewport <preset>",
    "Viewport preset: desktop, tablet, mobile, all, or comma-separated",
    "all",
  )
  .option("--max-response-bytes <n>", "Maximum HTTP response size", String(5 * 1024 * 1024))
  .option("--max-asset-bytes <n>", "Maximum raster asset download size", String(10 * 1024 * 1024))
  .action(async (url: string, opts: CliOptions) => {
    let viewports: ViewportPreset[];
    try {
      viewports = parseViewports(opts.viewport);
    } catch (err: unknown) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }

    const allowPages = opts.allowPages
      ? String(opts.allowPages)
          .split(",")
          .map((s: string) => s.trim())
          .filter(Boolean)
      : null;

    const options: CaptureOptions = {
      targetUrl: url,
      outputDir: opts.output,
      inventoryOnly: Boolean(opts.inventoryOnly),
      wordpressExport: opts.wordpressExport ?? null,
      allowPages,
      pageLimit: Number(opts.pageLimit),
      maxDepth: Number(opts.maxDepth),
      timeoutMs: Number(opts.timeout),
      requestIntervalMs: Number(opts.requestInterval),
      viewports,
      maxResponseBytes: Number(opts.maxResponseBytes),
      maxAssetBytes: Number(opts.maxAssetBytes),
      maxConcurrent: 1,
      repoRoot: REPO_ROOT,
    };

    if (!options.inventoryOnly && options.viewports.length === 0) {
      options.viewports = Object.keys(VIEWPORTS) as ViewportPreset[];
    }

    try {
      await runCapture(options);
      console.log(`Capture complete. Output: ${path.resolve(options.outputDir)}`);
    } catch (err: unknown) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});