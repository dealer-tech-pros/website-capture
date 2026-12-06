#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_REQUESTS } from "./limits.js";
import { parseViewports, REPO_ROOT, runCapture } from "./run-capture.js";
import type { CaptureOptions, ViewportPreset } from "./types.js";
import { VIEWPORTS } from "./types.js";

const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };

interface CliOptions {
  output: string;
  inventoryOnly?: boolean;
  offlineXml?: boolean;
  wordpressExport?: string;
  allowPages?: string;
  allowAssetOrigin?: string;
  egressProxy?: string;
  pageLimit: string;
  maxDepth: string;
  timeout: string;
  requestInterval: string;
  viewport: string;
  maxResponseBytes: string;
  maxAssetBytes: string;
  maxRequests: string;
}

function positiveInt(value: string, name: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

const program = new Command();

program
  .name("website-capture")
  .description(
    "Capture public websites as untrusted reference material for reconstruction. " +
      "Offline XML inventory does not use the network. Live inventory and browser capture " +
      "run only inside the isolated capture environment.",
  )
  .version(pkg.version)
  .argument("[url]", "Target website URL. Required unless --offline-xml is set.")
  .requiredOption("-o, --output <dir>", "Output directory outside any Git working tree")
  .option("--inventory-only", "Discover and inventory without browser capture", false)
  .option("--offline-xml", "Inventory a WordPress XML export with no network access", false)
  .option("--wordpress-export <path>", "WordPress WXR XML export path")
  .option("--allow-pages <urls>", "Comma-separated page URL allowlist")
  .option(
    "--allow-asset-origin <origins>",
    "Comma-separated extra asset origins. Each one still has to pass the public-address policy.",
  )
  .option(
    "--egress-proxy <url>",
    "HTTP egress proxy as an IP literal. Set by scripts/run-isolated-capture.sh.",
  )
  .option("--page-limit <n>", "Maximum pages to crawl", "50")
  .option("--max-depth <n>", "Maximum crawl depth from seed", "3")
  .option("--timeout <ms>", "Per-request and navigation timeout in ms", "30000")
  .option("--request-interval <ms>", "Minimum delay between HTTP requests in ms", "500")
  .option("--viewport <preset>", "desktop, tablet, mobile, all, or comma-separated", "all")
  .option("--max-response-bytes <n>", "Maximum HTTP response size", String(5 * 1024 * 1024))
  .option("--max-asset-bytes <n>", "Maximum raster asset size", String(10 * 1024 * 1024))
  .option("--max-requests <n>", "Maximum discovery and asset HTTP requests", String(DEFAULT_MAX_REQUESTS))
  .addHelpText(
    "after",
    `
Live capture:
  Live inventory and full browser capture are refused when this process has an
  IPv4 default route. Run scripts/run-isolated-capture.sh. An environment
  variable cannot enable live capture.

Limitations:
  GET and HEAD can still change server state. Downloaded files are untrusted.
  They are not sanitized and are not malware-free. WebSockets are disabled.
  Only ports 80 and 443 are captured through the egress proxy.

Examples:
  website-capture --offline-xml --wordpress-export ./export.xml -o /tmp/wxr-out
  scripts/run-isolated-capture.sh /tmp/capture-out https://example.test/ --inventory-only
  scripts/run-isolated-capture.sh /tmp/capture-out https://example.test/ --viewport all
`,
  )
  .action(async (url: string | undefined, opts: CliOptions) => {
    try {
      if (opts.offlineXml && url) {
        throw new Error("Do not pass a URL with --offline-xml. That mode does not use the network.");
      }
      if (!opts.offlineXml && !url) {
        throw new Error("A target URL is required unless --offline-xml is set.");
      }
      let viewports: ViewportPreset[];
      try {
        viewports = parseViewports(opts.viewport);
      } catch (err: unknown) {
        throw new Error(err instanceof Error ? err.message : String(err));
      }
      const allowPages = opts.allowPages
        ? opts.allowPages.split(",").map((s) => s.trim()).filter(Boolean)
        : null;
      const allowAssetOrigins = opts.allowAssetOrigin
        ? opts.allowAssetOrigin.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
      const requestInterval = /^\d+$/.test(opts.requestInterval) ? Number(opts.requestInterval) : NaN;
      if (!Number.isInteger(requestInterval) || requestInterval < 0) {
        throw new Error("request interval must be zero or a positive integer");
      }
      const options: CaptureOptions = {
        targetUrl: url ?? "",
        outputDir: opts.output,
        inventoryOnly: Boolean(opts.inventoryOnly || opts.offlineXml),
        offlineXml: Boolean(opts.offlineXml),
        wordpressExport: opts.wordpressExport ?? null,
        allowPages,
        allowAssetOrigins,
        egressProxy: opts.egressProxy ?? null,
        pageLimit: positiveInt(opts.pageLimit, "page limit"),
        maxDepth: positiveInt(opts.maxDepth, "max depth"),
        timeoutMs: positiveInt(opts.timeout, "timeout"),
        requestIntervalMs: requestInterval,
        viewports: viewports.length > 0 ? viewports : (Object.keys(VIEWPORTS) as ViewportPreset[]),
        maxResponseBytes: positiveInt(opts.maxResponseBytes, "max response bytes"),
        maxAssetBytes: positiveInt(opts.maxAssetBytes, "max asset bytes"),
        maxRequests: positiveInt(opts.maxRequests, "max requests"),
        maxConcurrent: 1,
        repoRoot: REPO_ROOT,
      };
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
