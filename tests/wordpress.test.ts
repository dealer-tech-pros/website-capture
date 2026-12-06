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
  });

  it("rejects unsafe XML entities", async () => {
    await expect(
      parseWordPressExport(path.join(fixtures, "unsafe-xxe.xml")),
    ).rejects.toThrow(/unsafe/i);
  });
});