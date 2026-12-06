import { safeFetch } from "../http/safe-fetch.js";
import { extractLinks, extractSeo } from "../parse/html-inventory.js";
import { isAllowedByRobots, loadRobots } from "./robots.js";
import { discoverSitemapUrls } from "./sitemap.js";
import type { AssetRecord, CaptureOptions, PageRecord, SeoRecord } from "../types.js";
import { matchesAllowlist, normalizeUrlForCrawl, urlId } from "../url/normalize.js";
import { isBlockedPath, isSameOrigin } from "../security/url-policy.js";
import { classifyAssetUrl, downloadRasterAsset } from "../assets/download.js";
import { parseWordPressExport } from "../wordpress/import.js";

export interface InventoryResult {
  pages: Map<string, PageRecord>;
  seo: SeoRecord[];
  assets: Map<string, AssetRecord>;
  redirects: { from: string; to: string; chain: PageRecord["redirectChain"] }[];
  errors: string[];
}

function createPageRecord(
  url: string,
  source: PageRecord["discoverySource"],
  parent: string | null,
  inNav: boolean,
): PageRecord {
  const normalized = normalizeUrlForCrawl(url);
  return {
    id: urlId(normalized),
    originalUrl: url,
    finalUrl: url,
    normalizedUrl: normalized,
    title: "",
    httpStatus: null,
    redirectChain: [],
    parentUrl: parent,
    inNavigation: inNav,
    discoverySource: source,
    captureStatus: "pending",
    errors: [],
    reviewCandidate: false,
    reviewReasons: [],
  };
}

export async function runInventory(options: CaptureOptions): Promise<InventoryResult> {
  const seed = await import("../security/url-policy.js").then((m) =>
    m.validateTargetUrl(options.targetUrl, "seed"),
  );
  const origin = new URL(`${seed.protocol}//${seed.host}`);

  const pages = new Map<string, PageRecord>();
  const seoRecords: SeoRecord[] = [];
  const assets = new Map<string, AssetRecord>();
  const redirects: InventoryResult["redirects"] = [];
  const errors: string[] = [];

  const robots = await loadRobots(origin, options.timeoutMs, options.maxResponseBytes);

  const seedNormalized = normalizeUrlForCrawl(seed.href);
  pages.set(
    seedNormalized,
    createPageRecord(seed.href, "seed", null, true),
  );

  const queue: {
    url: string;
    depth: number;
    parent: string | null;
    source: PageRecord["discoverySource"];
    inNav: boolean;
  }[] = [{ url: seed.href, depth: 0, parent: null, source: "seed", inNav: true }];

  const enqueue = (
    url: string,
    depth: number,
    parent: string | null,
    source: PageRecord["discoverySource"],
    inNav: boolean,
  ): void => {
    let parsed: URL;
    try {
      parsed = new URL(url, origin.href);
    } catch {
      return;
    }
    if (!isSameOrigin(parsed, origin)) return;
    if (isBlockedPath(parsed)) return;

    const normalized = normalizeUrlForCrawl(parsed.href);
    if (!matchesAllowlist(normalized, options.allowPages)) return;
    if (pages.has(normalized)) return;
    if (pages.size >= options.pageLimit) return;
    if (depth > options.maxDepth) return;
    if (!isAllowedByRobots(robots, parsed.href)) return;

    pages.set(normalized, createPageRecord(parsed.href, source, parent, inNav));
    queue.push({ url: parsed.href, depth, parent, source, inNav });
  };

  // WordPress export URLs
  if (options.wordpressExport) {
    try {
      const wpPages = await parseWordPressExport(options.wordpressExport);
      for (const wp of wpPages) {
        if (wp.permalink) {
          enqueue(wp.permalink, 0, null, "wordpress-export", false);
        }
        const existing = pages.get(normalizeUrlForCrawl(wp.permalink));
        const rec = existing ?? createPageRecord(wp.permalink, "wordpress-export", null, false);
        rec.title = wp.title || rec.title;
        rec.reviewCandidate = wp.reviewCandidate;
        rec.reviewReasons = wp.reviewReasons;
        pages.set(rec.normalizedUrl, rec);
      }
    } catch (err: unknown) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // Sitemaps
  try {
    const sitemapUrls = await discoverSitemapUrls(origin, options.timeoutMs, options.maxResponseBytes);
    for (const u of sitemapUrls) {
      enqueue(u, 0, null, "sitemap", false);
    }
  } catch (err: unknown) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  // Allowlist-only seeds
  if (options.allowPages) {
    for (const entry of options.allowPages) {
      enqueue(entry, 0, null, "allowlist", false);
    }
  }

  const visited = new Set<string>();

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;

    const normalized = normalizeUrlForCrawl(item.url);
    if (visited.has(normalized)) continue;
    visited.add(normalized);

  const record = pages.get(normalized);
  if (!record) continue;

    if (options.requestIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, options.requestIntervalMs));
    }

    try {
      const result = await safeFetch(item.url, {
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxResponseBytes,
        approvedOrigin: origin,
        context: "page-fetch",
      });

      record.httpStatus = result.status;
      record.finalUrl = result.finalUrl;
      record.redirectChain = result.redirectChain;
      if (result.finalUrl !== item.url) {
        redirects.push({
          from: item.url,
          to: result.finalUrl,
          chain: result.redirectChain,
        });
      }

      const contentType = result.headers.get("content-type") ?? "";
      if (contentType.includes("text/html")) {
        const html = result.body.toString("utf8");
        const links = extractLinks(html, result.finalUrl, origin);
        record.title = extractSeo(html, record.id, result.finalUrl).title ?? record.title;
        seoRecords.push(extractSeo(html, record.id, result.finalUrl));
        record.captureStatus = "inventoried";

        for (const nav of links.navigationUrls) {
          enqueue(nav, item.depth + 1, result.finalUrl, "navigation", true);
        }
        for (const link of links.hyperlinkUrls) {
          enqueue(link, item.depth + 1, result.finalUrl, "hyperlink", false);
        }
        for (const assetUrl of links.assetUrls) {
          const kind = classifyAssetUrl(assetUrl);
          const existing = assets.get(assetUrl);
          if (existing) {
            if (!existing.referencingPages.includes(result.finalUrl)) {
              existing.referencingPages.push(result.finalUrl);
            }
            continue;
          }
          if (kind === "raster") {
            const asset = await downloadRasterAsset(
              assetUrl,
              options.outputDir,
              origin,
              result.finalUrl,
              options.timeoutMs,
              options.maxAssetBytes,
            );
            assets.set(assetUrl, asset);
          } else {
            assets.set(assetUrl, {
              id: urlId(assetUrl),
              originalUrl: assetUrl,
              localFilename: null,
              detectedType: kind,
              fileSize: null,
              width: null,
              height: null,
              sha256: null,
              referencingPages: [result.finalUrl],
              downloaded: false,
              errors: [`Referenced ${kind} asset (not downloaded in v0.1.0)`],
            });
          }
        }
      } else {
        record.captureStatus = "skipped";
        record.errors.push(`Non-HTML content type: ${contentType}`);
      }
    } catch (err: unknown) {
      record.captureStatus = "failed";
      record.errors.push(err instanceof Error ? err.message : String(err));
      errors.push(`${item.url}: ${record.errors[record.errors.length - 1]}`);
    }
  }

  return { pages, seo: seoRecords, assets, redirects, errors };
}