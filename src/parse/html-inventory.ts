import * as cheerio from "cheerio";
import type { SeoRecord } from "../types.js";
import { normalizeUrlForCrawl } from "../url/normalize.js";

export interface LinkInventory {
  navigationUrls: string[];
  hyperlinkUrls: string[];
  assetUrls: string[];
  externalServiceRefs: string[];
}

export function extractLinks(html: string, pageUrl: string, origin: URL): LinkInventory {
  const $ = cheerio.load(html);
  const navigationUrls = new Set<string>();
  const hyperlinkUrls = new Set<string>();
  const assetUrls = new Set<string>();
  const externalServiceRefs = new Set<string>();

  $("nav a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (href) navigationUrls.add(normalizeUrlForCrawl(href, new URL(pageUrl)));
  });

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (href) hyperlinkUrls.add(normalizeUrlForCrawl(href, new URL(pageUrl)));
  });

  const addAsset = (raw: string | undefined): void => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("data:")) return;
    assetUrls.add(normalizeUrlForCrawl(trimmed, new URL(pageUrl)));
  };
  const addSrcset = (raw: string | undefined): void => {
    if (!raw) return;
    for (const part of raw.split(",")) {
      addAsset(part.trim().split(/\s+/)[0]);
    }
  };
  $("img, source").each((_, el) => {
    const node = $(el);
    for (const attr of ["src", "data-src", "data-lazy-src", "data-original", "data-lazy"]) {
      addAsset(node.attr(attr));
    }
    addSrcset(node.attr("srcset"));
    addSrcset(node.attr("data-srcset"));
    try {
      const src = node.attr("src") ?? node.attr("data-src");
      if (!src) return;
      const u = new URL(src, pageUrl);
      if (u.origin !== origin.origin) externalServiceRefs.add(u.origin);
    } catch {
      // ignore malformed references
    }
  });

  $("[style]").each((_, el) => {
    const style = $(el).attr("style") ?? "";
    const bg = /url\(['"]?([^'")]+)['"]?\)/gi;
    let m: RegExpExecArray | null;
    while ((m = bg.exec(style)) !== null) {
      if (m[1]) assetUrls.add(normalizeUrlForCrawl(m[1], new URL(pageUrl)));
    }
  });

  $("link[rel='stylesheet'][href], link[href][as='font']").each((_, el) => {
    const href = $(el).attr("href");
    if (href) assetUrls.add(normalizeUrlForCrawl(href, new URL(pageUrl)));
  });

  $("script[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src) return;
    try {
      const u = new URL(src, pageUrl);
      if (u.origin !== origin.origin) {
        externalServiceRefs.add(u.origin);
      }
    } catch {
      // ignore
    }
  });

  $("iframe[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src) return;
    try {
      const u = new URL(src, pageUrl);
      if (u.origin !== origin.origin) {
        externalServiceRefs.add(u.origin);
      }
    } catch {
      // ignore
    }
  });

  return {
    navigationUrls: [...navigationUrls],
    hyperlinkUrls: [...hyperlinkUrls],
    assetUrls: [...assetUrls],
    externalServiceRefs: [...externalServiceRefs],
  };
}

export function extractSeo(html: string, pageId: string, url: string): SeoRecord {
  const $ = cheerio.load(html);
  const title = $("title").first().text().trim() || null;
  const metaDescription =
    $('meta[name="description"]').attr("content")?.trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    null;
  const canonical = $('link[rel="canonical"]').attr("href")?.trim() || null;
  const robots = $('meta[name="robots"]').attr("content")?.trim() || null;

  const openGraph: Record<string, string> = {};
  $('meta[property^="og:"]').each((_, el) => {
    const prop = $(el).attr("property");
    const content = $(el).attr("content");
    if (prop && content) openGraph[prop] = content;
  });

  const structuredData: string[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const text = $(el).text().trim();
    if (text) structuredData.push(text);
  });

  const headings: { level: number; text: string }[] = [];
  $("h1,h2,h3,h4,h5,h6").each((_, el) => {
    const tag = "name" in el && typeof el.name === "string" ? el.name.toLowerCase() : "h1";
    const level = Number(tag.replace("h", "")) || 1;
    const text = $(el).text().trim();
    if (text) headings.push({ level, text });
  });

  const sitemapRefs: string[] = [];
  $('link[rel="sitemap"]').each((_, el) => {
    const href = $(el).attr("href");
    if (href) sitemapRefs.push(href);
  });

  const imageAlts: { src: string; alt: string }[] = [];
  $("img[src]").each((_, el) => {
    const src = $(el).attr("src") ?? "";
    const alt = $(el).attr("alt") ?? "";
    imageAlts.push({ src, alt });
  });

  const forms: SeoRecord["forms"] = [];
  $("form").each((_, formEl) => {
    const form = $(formEl);
    const action = form.attr("action") ?? "";
    const method = (form.attr("method") ?? "get").toLowerCase();
    const fields: { name: string; type: string; label: string }[] = [];
    form.find("input, select, textarea").each((__, fieldEl) => {
      const field = $(fieldEl);
      const name = field.attr("name") ?? field.attr("id") ?? "";
      const type = field.attr("type") ?? fieldEl.tagName?.toLowerCase() ?? "text";
      const label = field.attr("aria-label") ?? field.attr("placeholder") ?? "";
      if (name || type) fields.push({ name, type, label });
    });
    forms.push({ action, method, fields });
  });

  const fontReferences: string[] = [];
  $("link[rel='stylesheet'][href]").each((_, el) => {
    const href = $(el).attr("href");
    if (href && /font|typeface|googleapis/i.test(href)) {
      fontReferences.push(normalizeUrlForCrawl(href, new URL(url)));
    }
  });

  const linkInventory = extractLinks(html, url, new URL(url));

  return {
    pageId,
    url,
    title,
    metaDescription,
    canonical,
    openGraph,
    structuredData,
    headings,
    robots,
    sitemapRefs,
    imageAlts,
    forms,
    fontReferences,
    externalServiceRefs: linkInventory.externalServiceRefs,
  };
}