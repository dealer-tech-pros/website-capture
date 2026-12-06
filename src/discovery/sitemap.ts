import { XMLParser } from "fast-xml-parser";
import { safeFetch } from "../http/safe-fetch.js";
import { normalizeUrlForCrawl } from "../url/normalize.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  processEntities: false,
  htmlEntities: false,
});

export async function discoverSitemapUrls(
  origin: URL,
  timeoutMs: number,
  maxBytes: number,
): Promise<string[]> {
  const candidates = [
    new URL("/sitemap.xml", origin).href,
    new URL("/sitemap_index.xml", origin).href,
  ];
  const found = new Set<string>();

  for (const sitemapUrl of candidates) {
    try {
      const urls = await fetchSitemapUrls(sitemapUrl, origin, timeoutMs, maxBytes);
      for (const u of urls) {
        found.add(normalizeUrlForCrawl(u, origin));
      }
    } catch {
      // Sitemap optional
    }
  }

  return [...found];
}

async function fetchSitemapUrls(
  sitemapUrl: string,
  origin: URL,
  timeoutMs: number,
  maxBytes: number,
): Promise<string[]> {
  const result = await safeFetch(sitemapUrl, {
    timeoutMs,
    maxBytes,
    approvedOrigin: origin,
    context: "sitemap",
  });
  if (result.status >= 400) {
    return [];
  }
  const text = result.body.toString("utf8");
  if (text.includes("<!ENTITY") || text.includes("<!DOCTYPE")) {
    if (/<!DOCTYPE[^>]*\[/i.test(text) || /<!ENTITY/i.test(text)) {
      throw new Error("Rejected unsafe XML in sitemap");
    }
  }
  const doc = parser.parse(text) as Record<string, unknown>;
  const urls: string[] = [];

  const urlset = doc.urlset as { url?: unknown } | undefined;
  if (urlset?.url) {
    const entries = Array.isArray(urlset.url) ? urlset.url : [urlset.url];
    for (const entry of entries) {
      const loc = (entry as { loc?: string }).loc;
      if (loc) urls.push(loc);
    }
  }

  const index = doc.sitemapindex as { sitemap?: unknown } | undefined;
  if (index?.sitemap) {
    const entries = Array.isArray(index.sitemap) ? index.sitemap : [index.sitemap];
    for (const entry of entries) {
      const loc = (entry as { loc?: string }).loc;
      if (loc) {
        const nested = await fetchSitemapUrls(loc, origin, timeoutMs, maxBytes);
        urls.push(...nested);
      }
    }
  }

  return urls;
}