import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseWordPressExport } from "../src/wordpress/import.js";

const fixtures = path.join(import.meta.dirname, "fixtures");

describe("WordPress export", () => {
  it("imports published pages only", async () => {
    const pages = await parseWordPressExport(
      path.join(fixtures, "synthetic-wordpress.xml"),
    );
    expect(pages).toHaveLength(2);
    expect(pages.map((p) => p.slug).sort()).toEqual(["about", "demo-landing"]);
    expect(pages.find((p) => p.slug === "demo-landing")?.reviewCandidate).toBe(true);
    const serialized = JSON.stringify(pages);
    expect(serialized).not.toContain("fixture-post-password");
    expect(serialized).not.toContain("author-secret@example.test");
    expect(pages.find((p) => p.slug === "about")?.content).toContain("[gallery ids=\"9\"]");
    expect(pages.find((p) => p.slug === "about")?.content).toContain("<!DOCTYPE html>");
  });

  it("rejects an external DTD without an entity declaration", async () => {
    await expect(
      parseWordPressExport(path.join(fixtures, "doctype-external.xml")),
    ).rejects.toThrow(/DTD|unsafe/i);
  });

  it("rejects an oversized export before parse", async () => {
    const { MAX_XML_BYTES } = await import("../src/limits.js");
    const file = path.join(os.tmpdir(), `wc-xml-${Date.now()}.xml`);
    await fs.writeFile(file, `<rss>${"x".repeat(MAX_XML_BYTES)}</rss>`);
    await expect(parseWordPressExport(file)).rejects.toThrow(/size limit/);
    await fs.unlink(file);
  });

  it("rejects unsafe XML entities", async () => {
    await expect(
      parseWordPressExport(path.join(fixtures, "unsafe-xxe.xml")),
    ).rejects.toThrow(/unsafe/i);
  });
});