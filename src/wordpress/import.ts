import fs from "node:fs/promises";
import { XMLParser } from "fast-xml-parser";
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

function reviewFlags(title: string, slug: string, content: string): { candidate: boolean; reasons: string[] } {
  const reasons: string[] = [];
  for (const { reason, re } of REVIEW_PATTERNS) {
    if (re.test(title) || re.test(slug) || re.test(content)) {
      reasons.push(reason);
    }
  }
  return { candidate: reasons.length > 0, reasons };
}

export async function parseWordPressExport(filePath: string): Promise<WordPressPage[]> {
  const xml = await fs.readFile(filePath, "utf8");

  if (/<!DOCTYPE[^>]*\[/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new Error("Rejected unsafe WordPress export XML (external entities or DTD subsets)");
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    processEntities: false,
    htmlEntities: false,
    isArray: (name) =>
      ["item", "wp:postmeta", "category", "wp:comment"].includes(name),
  });

  const doc = parser.parse(xml) as {
    rss?: {
      channel?: {
        item?: unknown;
      };
    };
  };

  const items = doc.rss?.channel?.item;
  if (!items) {
    return [];
  }
  const itemList = Array.isArray(items) ? items : [items];

  const pages: WordPressPage[] = [];

  for (const item of itemList) {
    const row = item as Record<string, unknown>;
    const postType = xmlText(row["wp:post_type"]);
    if (postType !== "page") {
      continue;
    }

    const status = xmlText(row["wp:status"]);
    if (PRIVATE_STATUSES.has(status)) {
      continue;
    }
    if (status !== "publish") {
      continue;
    }

    const title = xmlText(row.title).trim();
    const wpId = xmlText(row["wp:post_id"]);
    const slug = xmlText(row["wp:post_name"]);
    const parentRaw = xmlText(row["wp:post_parent"]);
    const parentId = parentRaw && parentRaw !== "0" ? parentRaw : null;
    const link = xmlText(row.link);
    const encoded = row["content:encoded"];
    const content = typeof encoded === "string" ? encoded : "";

    const mediaRefs: { id: string; url: string }[] = [];
    const attachmentMatches = content.matchAll(/wp-image-(\d+)/g);
    for (const m of attachmentMatches) {
      mediaRefs.push({ id: m[1] ?? "", url: "" });
    }
    const urlMatches = content.matchAll(/https?:\/\/[^\s"'<>]+\.(?:jpe?g|png|gif|webp)/gi);
    for (const m of urlMatches) {
      mediaRefs.push({ id: "", url: m[0] ?? "" });
    }

    const review = reviewFlags(title, slug, content);

    pages.push({
      wpId,
      title,
      slug,
      permalink: link,
      parentId,
      status,
      content,
      mediaRefs,
      reviewCandidate: review.candidate,
      reviewReasons: review.reasons,
    });
  }

  return pages;
}