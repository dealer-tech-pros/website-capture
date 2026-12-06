import { classifyAssetUrl, downloadRasterAsset } from "../assets/download.js";
import { loadRobots, isAllowedByRobots } from "./robots.js";
import { discoverSitemapUrls } from "./sitemap.js";
import { safeFetch, type SafeFetchOptions } from "../http/safe-fetch.js";
import { RequestBudget } from "../http/request-budget.js";
import { DEFAULT_MAX_REQUESTS } from "../limits.js";
import { extractLinks, extractSeo } from "../parse/html-inventory.js";
import type { Runtime } from "../security/dns.js";
import { isApprovedAssetUrl, isApprovedSiteUrl, isBlockedPath } from "../security/url-policy.js";
import type {
  AssetRecord,
  BlockedRequest,
  CaptureOptions,
  PageRecord,
  SeoRecord,
} from "../types.js";
import { matchesAllowlist, normalizeUrlForCrawl, urlId } from "../url/normalize.js";
import { parseWordPressExport } from "../wordpress/import.js";

export interface InventoryResult {
  pages: Map<string, PageRecord>;
  seo: SeoRecord[];
  assets: Map<string, AssetRecord>;
  redirects: { from: string; to: string; chain: PageRecord["redirectChain"] }[];
  errors: string[];
  blocked: BlockedRequest[];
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

function fetchBase(options: CaptureOptions, runtime: Runtime, budget: RequestBudget): Omit<
  SafeFetchOptions,
  "approvedOrigin" | "context"
> {
  return {
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxResponseBytes,
    runtime,
    budget,
    egressProxy: options.egressProxy ?? null,
  };
}

export async function runInventory(
  options: CaptureOptions,
  runtime: Runtime,
  budget: RequestBudget,
): Promise<InventoryResult> {
  const seed = await import("../security/url-policy.js").then((m) =>
    m.validateTargetUrl(options.targetUrl, "seed", runtime),
  );
  const origin = new URL(`${seed.protocol}//${seed.host}`);
  const allowAssetOrigins = options.allowAssetOrigins ?? [];
  const base = fetchBase(options, runtime, budget);

  const pages = new Map<string, PageRecord>();
  const seoRecords: SeoRecord[] = [];
  const assets = new Map<string, AssetRecord>();
  const redirects: InventoryResult["redirects"] = [];
  const errors: string[] = [];
  const blocked: BlockedRequest[] = [];

  const robots = await loadRobots(origin, base);
  const seedNormalized = normalizeUrlForCrawl(seed.href);
  const seedRecord = createPageRecord(seed.href, "seed", null, true);
  pages.set(seedNormalized, seedRecord);

  const queue: {
    url: string;
    depth: number;
    parent: string | null;
    source: PageRecord["discoverySource"];
    inNav: boolean;
  }[] = [];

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
    if (!isApprovedSiteUrl(parsed, origin)) {
      blocked.push({
        url: parsed.href,
        method: "GET",
        reason: "Outside the approved site",
        phase: "discovery",
      });
      return;
    }
    if (isBlockedPath(parsed)) {
      blocked.push({
        url: parsed.href,
        method: "GET",
        reason: "Administrative or authentication path",
        phase: "discovery",
      });
      return;
    }
    const normalized = normalizeUrlForCrawl(parsed.href);
    if (!matchesAllowlist(normalized, options.allowPages)) return;
    if (!isAllowedByRobots(robots.parser, parsed.href)) return;
    if (pages.has(normalized)) return;
    if (pages.size >= options.pageLimit) return;
    if (depth > options.maxDepth) return;
    pages.set(normalized, createPageRecord(parsed.href, source, parent, inNav));
    queue.push({ url: parsed.href, depth, parent, source, inNav });
  };

  const seedBlocked = isBlockedPath(seed);
  const seedRobots = isAllowedByRobots(robots.parser, seed.href);
  const seedAllowed = matchesAllowlist(seedNormalized, options.allowPages);
  if (seedBlocked || !seedRobots || !seedAllowed) {
    seedRecord.captureStatus = "skipped";
    if (seedBlocked) seedRecord.errors.push("Blocked path pattern");
    if (!seedRobots) seedRecord.errors.push("Disallowed by robots.txt");
    if (!seedAllowed) seedRecord.errors.push("Not on the page allowlist");
    blocked.push({
      url: seed.href,
      method: "GET",
      reason: seedRecord.errors.join("; "),
      phase: "discovery",
    });
  } else {
    queue.push({ url: seed.href, depth: 0, parent: null, source: "seed", inNav: true });
  }

  if (options.wordpressExport) {
    try {
      const wpPages = await parseWordPressExport(options.wordpressExport);
      for (const wp of wpPages) {
        if (!wp.permalink) continue;
        enqueue(wp.permalink, 0, null, "wordpress-export", false);
        const existing = pages.get(normalizeUrlForCrawl(wp.permalink));
        if (!existing) continue;
        existing.title = wp.title || existing.title;
        existing.reviewCandidate = wp.reviewCandidate;
        existing.reviewReasons = wp.reviewReasons;
      }
    } catch (err: unknown) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  try {
    const sitemapUrls = await discoverSitemapUrls(origin, base, robots.sitemaps, blocked);
    for (const u of sitemapUrls) {
      enqueue(u, 0, null, "sitemap", false);
    }
  } catch (err: unknown) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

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

    try {
      const result = await safeFetch(item.url, {
        ...base,
        approvedOrigin: origin,
        context: "page-fetch",
      });
      record.httpStatus = result.status;
      record.finalUrl = result.finalUrl;
      record.redirectChain = result.redirectChain;
      if (result.finalUrl !== item.url) {
        redirects.push({ from: item.url, to: result.finalUrl, chain: result.redirectChain });
      }
      const contentType = result.headers.get("content-type") ?? "";
      if (!contentType.includes("text/html")) {
        record.captureStatus = "skipped";
        record.errors.push(`Non-HTML content type: ${contentType}`);
        continue;
      }
      const html = result.body.toString("utf8");
      const links = extractLinks(html, result.finalUrl, origin);
      const seo = extractSeo(html, record.id, result.finalUrl);
      record.title = seo.title ?? record.title;
      seoRecords.push(seo);
      record.captureStatus = "inventoried";
      for (const ref of links.externalServiceRefs) {
        blocked.push({
          url: ref,
          method: "GET",
          reason: "Third-party reference recorded and not requested",
          phase: "discovery",
        });
      }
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
          let assetParsed: URL;
          try {
            assetParsed = new URL(assetUrl);
          } catch {
            continue;
          }
          if (!isApprovedAssetUrl(assetParsed, origin, allowAssetOrigins)) {
            blocked.push({
              url: assetUrl,
              method: "GET",
              reason: "Third-party asset URL not downloaded",
              phase: "discovery",
            });
            assets.set(assetUrl, {
              id: urlId(assetUrl),
              originalUrl: assetUrl,
              localFilename: null,
              detectedType: null,
              fileSize: null,
              width: null,
              height: null,
              sha256: null,
              referencingPages: [result.finalUrl],
              downloaded: false,
              errors: ["Third-party asset URL not downloaded"],
            });
            continue;
          }
          const asset = await downloadRasterAsset(
            assetUrl,
            options.outputDir,
            origin,
            result.finalUrl,
            base,
            allowAssetOrigins,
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
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      record.captureStatus = "failed";
      record.errors.push(message);
      errors.push(`${item.url}: ${message}`);
      if (message.includes("Request budget exhausted")) break;
    }
  }

  return { pages, seo: seoRecords, assets, redirects, errors, blocked };
}

export function createRequestBudget(options: CaptureOptions): RequestBudget {
  return new RequestBudget(options.maxRequests ?? DEFAULT_MAX_REQUESTS, options.requestIntervalMs);
}
