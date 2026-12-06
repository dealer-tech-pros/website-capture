import { XMLParser } from "fast-xml-parser";
import { safeFetch, type SafeFetchOptions } from "../http/safe-fetch.js";
import { MAX_SITEMAP_DEPTH, MAX_SITEMAP_FETCHES, MAX_SITEMAP_URLS } from "../limits.js";
import { isApprovedSiteUrl } from "../security/url-policy.js";
import type { BlockedRequest } from "../types.js";
import { normalizeUrlForCrawl } from "../url/normalize.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  processEntities: false,
  htmlEntities: false,
  maxNestedTags: 32,
});

function asList(value: unknown): Record<string, unknown>[] {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object");
}

function locOf(entry: Record<string, unknown>): string | null {
  const loc = entry.loc;
  return typeof loc === "string" && loc.trim() ? loc.trim() : null;
}

export async function discoverSitemapUrls(
  origin: URL,
  fetchOptions: Omit<SafeFetchOptions, "approvedOrigin" | "context">,
  extraSitemaps: readonly string[],
  blocked: BlockedRequest[],
): Promise<string[]> {
  const seeds = [
    new URL("/sitemap.xml", origin).href,
    new URL("/sitemap_index.xml", origin).href,
    ...extraSitemaps,
  ];
  const visited = new Set<string>();
  const pageUrls = new Set<string>();
  let fetches = 0;

  const consider = (raw: string): void => {
    if (pageUrls.size >= MAX_SITEMAP_URLS) return;
    let parsed: URL;
    try {
      parsed = new URL(raw, origin.href);
    } catch {
      blocked.push({ url: raw, method: "GET", reason: "Invalid sitemap URL", phase: "discovery" });
      return;
    }
    if (!isApprovedSiteUrl(parsed, origin)) {
      blocked.push({
        url: parsed.href,
        method: "GET",
        reason: "Sitemap URL is outside the approved site",
        phase: "discovery",
      });
      return;
    }
    pageUrls.add(normalizeUrlForCrawl(parsed.href, origin));
  };

  const fetchOne = async (sitemapUrl: string, depth: number): Promise<void> => {
    if (depth > MAX_SITEMAP_DEPTH || fetches >= MAX_SITEMAP_FETCHES) return;
    let parsed: URL;
    try {
      parsed = new URL(sitemapUrl, origin.href);
    } catch {
      blocked.push({ url: sitemapUrl, method: "GET", reason: "Invalid sitemap URL", phase: "discovery" });
      return;
    }
    if (!isApprovedSiteUrl(parsed, origin)) {
      blocked.push({
        url: parsed.href,
        method: "GET",
        reason: "Sitemap URL is outside the approved site",
        phase: "discovery",
      });
      return;
    }
    const key = normalizeUrlForCrawl(parsed.href, origin);
    if (visited.has(key)) return;
    visited.add(key);
    fetches += 1;

    const result = await safeFetch(parsed.href, {
      ...fetchOptions,
      approvedOrigin: origin,
      context: "sitemap",
    });
    if (result.status >= 400) return;
    const text = result.body.toString("utf8");
    const outsideCdata = text.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
    if (/<!DOCTYPE/i.test(outsideCdata) || /<!ENTITY/i.test(outsideCdata)) {
      throw new Error("Rejected unsafe XML in sitemap");
    }
    const doc = parser.parse(text) as Record<string, unknown>;
    const urlset = doc.urlset as { url?: unknown } | undefined;
    for (const entry of asList(urlset?.url)) {
      const loc = locOf(entry);
      if (loc) consider(loc);
    }
    if (pageUrls.size >= MAX_SITEMAP_URLS) return;
    const index = doc.sitemapindex as { sitemap?: unknown } | undefined;
    for (const entry of asList(index?.sitemap)) {
      const loc = locOf(entry);
      if (!loc) continue;
      let nested: URL;
      try {
        nested = new URL(loc, parsed.href);
      } catch {
        blocked.push({ url: loc, method: "GET", reason: "Invalid sitemap index entry", phase: "discovery" });
        continue;
      }
      if (!isApprovedSiteUrl(nested, origin)) {
        blocked.push({
          url: nested.href,
          method: "GET",
          reason: "Sitemap index entry is outside the approved site",
          phase: "discovery",
        });
        continue;
      }
      if (visited.has(normalizeUrlForCrawl(nested.href, origin))) continue;
      if (depth + 1 > MAX_SITEMAP_DEPTH || fetches >= MAX_SITEMAP_FETCHES) {
        blocked.push({
          url: nested.href,
          method: "GET",
          reason: "Sitemap recursion limit reached",
          phase: "discovery",
        });
        continue;
      }
      await fetchOne(nested.href, depth + 1);
    }
  };

  for (const sitemapUrl of seeds) {
    try {
      await fetchOne(sitemapUrl, 0);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("Request budget exhausted")) throw err;
      blocked.push({ url: sitemapUrl, method: "GET", reason: message, phase: "discovery" });
    }
  }

  return [...pageUrls];
}
