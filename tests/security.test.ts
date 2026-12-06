import { describe, expect, it } from "vitest";
import { isBlockedIpAddress } from "../src/security/ip-policy.js";
import { resolveSafeOutputDir, safeJoinOutput } from "../src/security/output-path.js";
import { validateRedirectUrl, validateTargetUrl } from "../src/security/url-policy.js";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";

describe("IP policy", () => {
  it("blocks loopback and cloud metadata", () => {
    expect(isBlockedIpAddress("127.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("10.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("169.254.169.254")).toBe(true);
  });

  it("allows public IPv4", () => {
    expect(isBlockedIpAddress("93.184.216.34")).toBe(false);
  });
});

describe("URL policy", () => {
  it("rejects non-http schemes", async () => {
    await expect(validateTargetUrl("file:///etc/passwd", "test")).rejects.toThrow(/HTTP/);
  });

  it("blocks private hosts in normal mode", async () => {
    await expect(validateTargetUrl("http://127.0.0.1/", "test")).rejects.toThrow();
  });

  it("blocks cross-origin redirects", async () => {
    const from = new URL("https://example.test/a");
    const approved = new URL("https://example.test/");
    await expect(
      validateRedirectUrl(from, "https://evil.test/b", approved, "test"),
    ).rejects.toThrow(/Cross-origin/);
  });
});

describe("output paths", () => {
  it("rejects output inside repository", async () => {
    const repo = path.join(os.tmpdir(), "wc-repo-test");
    await fs.mkdir(repo, { recursive: true });
    await expect(resolveSafeOutputDir(path.join(repo, "out"), repo)).rejects.toThrow(
      /inside the source repository/,
    );
  });

  it("blocks traversal joins", () => {
    const base = path.join(os.tmpdir(), "wc-out");
    expect(() => safeJoinOutput(base, "..", "etc", "passwd")).toThrow(/traversal/);
  });
});