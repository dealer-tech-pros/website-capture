import fs from "node:fs/promises";
import { XMLParser } from "fast-xml-parser";
import { MAX_XML_BYTES } from "../limits.js";
import type { WordPressPage } from "../types.js";
import { xmlText } from "./xml-text.js";

const PRIVATE_STATUSES = new Set(["private", "draft", "pending", "future", "trash", "auto-draft"]);

const REVIEW_PATTERNS: { reason: string; re: RegExp }[] = [
  { reason: "title-contains-demo", re: /\bdemo\b/i },
  { reason: "title-contains-test", re: /\btest\b/i },
  { reason: "title-contains-sample", re: /\bsample\b/i },
  { reason: "slug-contains-copy", re: /-copy(-\d+)?$/i },
  { reason: "slug-contains-old", re: /-old$/i },
  { reason: "content-lorem-ipsum", re: /lorem ipsum/i },
];

const SENSITIVE_KEYS = new Set([
  "wp:post_password",
  "wp:author",
  "wp:author_email",
  "wp:author_login",
  "dc:creator",
]);

function reviewFlags(title: string, slug: string, content: string): { candidate: boolean; reasons: string[] } {
  const reasons: string[] = [];
  for (const { reason, re } of REVIEW_PATTERNS) {
    if (re.test(title) || re.test(slug) || re.test(content)) reasons.push(reason);
  }
  return { candidate: reasons.length > 0, reasons };
}

function xmlOutsideCdata(xml: string): string {
  return xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
}

function mediaRefsFromContent(content: string): { id: string; url: string }[] {
  const refs: { id: string; url: string }[] = [];
  for (const match of content.matchAll(/wp-image-(\d+)/g)) {
    refs.push({ id: match[1] ?? "", url: "" });
  }
  const attr = /(?:src|data-src|data-lazy-src|data-original)\s*=\s*["']([^"']+)["']/gi;
  for (const match of content.matchAll(attr)) {
    if (match[1]) refs.push({ id: "", url: match[1] });
  }
  const srcset = /(?:srcset|data-srcset)\s*=\s*["']([^"']+)["']/gi;
  for (const match of content.matchAll(srcset)) {
    const value = match[1] ?? "";
    for (const part of value.split(",")) {
      const url = part.trim().split(/\s+/)[0];
      if (url) refs.push({ id: "", url });
    }
  }
  return refs;
}

export async function parseWordPressExport(filePath: string): Promise<WordPressPage[]> {
  const stat = await fs.stat(filePath);
  if (stat.size > MAX_XML_BYTES) {
    throw new Error(`WordPress export exceeds size limit (${MAX_XML_BYTES} bytes)`);
  }
  const xml = await fs.readFile(filePath, "utf8");
  if (Buffer.byteLength(xml) > MAX_XML_BYTES) {
    throw new Error(`WordPress export exceeds size limit (${MAX_XML_BYTES} bytes)`);
  }
  const prolog = xmlOutsideCdata(xml);
  if (/<!DOCTYPE/i.test(prolog) || /<!ENTITY/i.test(prolog) || /<!ATTLIST/i.test(prolog)) {
    throw new Error("Rejected unsafe WordPress export XML (DTD or entity declaration)");
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    processEntities: false,
    htmlEntities: false,
    maxNestedTags: 64,
    isArray: (name) => ["item", "wp:postmeta", "category", "wp:comment"].includes(name),
  });

  const doc = parser.parse(xml) as {
    rss?: { channel?: { item?: unknown } };
  };
  const items = doc.rss?.channel?.item;
  if (!items) return [];
  const itemList = Array.isArray(items) ? items : [items];
  const pages: WordPressPage[] = [];

  for (const item of itemList) {
    const row = item as Record<string, unknown>;
    for (const key of SENSITIVE_KEYS) {
      if (key === "wp:post_password") continue;
      delete row[key];
    }
    if (xmlText(row["wp:post_type"]) !== "page") continue;
    const status = xmlText(row["wp:status"]);
    if (status !== "publish" || PRIVATE_STATUSES.has(status)) continue;
    if (xmlText(row["wp:post_password"]).trim() !== "") continue;

    const title = xmlText(row.title).trim();
    const slug = xmlText(row["wp:post_name"]);
    const encoded = row["content:encoded"];
    const content = typeof encoded === "string" ? encoded : "";
    const review = reviewFlags(title, slug, content);
    const parentRaw = xmlText(row["wp:post_parent"]);
    pages.push({
      wpId: xmlText(row["wp:post_id"]),
      title,
      slug,
      permalink: xmlText(row.link),
      parentId: parentRaw && parentRaw !== "0" ? parentRaw : null,
      status,
      content,
      mediaRefs: mediaRefsFromContent(content),
      reviewCandidate: review.candidate,
      reviewReasons: review.reasons,
    });
  }

  return pages;
}
