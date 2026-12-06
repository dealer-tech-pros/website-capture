import { describe, expect, it } from "vitest";
import { matchesAllowlist, normalizeUrlForCrawl } from "../src/url/normalize.js";

describe("normalizeUrlForCrawl", () => {
  it("removes hash and trailing slash", () => {
    expect(normalizeUrlForCrawl("https://example.test/page/#section")).toBe(
      "https://example.test/page",
    );
    expect(normalizeUrlForCrawl("https://example.test/")).toBe("https://example.test/");
  });

  it("deduplicates equivalent URLs", () => {
    const a = normalizeUrlForCrawl("https://example.test/about/");
    const b = normalizeUrlForCrawl("https://example.test/about");
    expect(a).toBe(b);
  });

  it("enforces allowlist when provided", () => {
    const normalized = normalizeUrlForCrawl("https://example.test/about");
    expect(matchesAllowlist(normalized, ["https://example.test/about/"])).toBe(true);
    expect(matchesAllowlist(normalized, ["https://example.test/contact"])).toBe(false);
  });
});