import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isBlockedIpAddress } from "../src/security/ip-policy.js";
import { productionRuntime } from "../src/security/dns.js";
import { resolveSafeOutputDir, safeJoinOutput, safeWriteFile } from "../src/security/output-path.js";
import {
  isAllowedRedirect,
  validateRedirectUrl,
  validateTargetUrl,
} from "../src/security/url-policy.js";

const BLOCKED = [
  "0.0.0.0",
  "0.1.2.3",
  "127.0.0.1",
  "10.0.0.1",
  "172.16.0.1",
  "192.168.1.1",
  "169.254.169.254",
  "100.64.0.1",
  "192.0.2.1",
  "198.51.100.1",
  "203.0.113.1",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "fc00::1",
  "fe80::1",
  "fec0::1",
  "ff02::1",
  "::ffff:127.0.0.1",
  "::ffff:10.0.0.1",
  "::ffff:169.254.169.254",
  "64:ff9b::127.0.0.1",
  "64:ff9b:1::8.8.8.8",
  "2002:7f00:1::",
  "2130706433",
  "0x7f000001",
  "0177.0.0.1",
  "127.1",
];

describe("IP policy", () => {
  it("blocks non-public and transition addresses", () => {
    for (const ip of BLOCKED) {
      expect(isBlockedIpAddress(ip), ip).toBe(true);
    }
  });

  it("allows public unicast and public addresses embedded in transition ranges", () => {
    for (const ip of ["93.184.216.34", "8.8.8.8", "1.1.1.1", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8", "2002:0808:0808::", "2606:4700:4700::1111"]) {
      expect(isBlockedIpAddress(ip), ip).toBe(false);
    }
  });
});

describe("URL policy", () => {
  it("rejects non-http schemes and credentials", async () => {
    await expect(validateTargetUrl("file:///etc/passwd", "test", productionRuntime)).rejects.toThrow(/HTTP/);
    await expect(validateTargetUrl("http://user:pass@example.test/", "test", productionRuntime)).rejects.toThrow(
      /credentials/,
    );
  });

  it("blocks private literal hosts", async () => {
    await expect(validateTargetUrl("http://127.0.0.1/", "test", productionRuntime)).rejects.toThrow(/Blocked/);
    await expect(validateTargetUrl("http://0.0.0.0/", "test", productionRuntime)).rejects.toThrow(/Blocked/);
  });

  it("blocks cross-origin redirects and HTTPS downgrades", async () => {
    const from = new URL("https://example.test/a");
    const approved = new URL("https://example.test/");
    await expect(
      validateRedirectUrl(from, "https://evil.test/b", approved, "test", productionRuntime),
    ).rejects.toThrow(/Cross-origin/);
    await expect(
      validateRedirectUrl(from, "http://example.test/a", approved, "test", productionRuntime),
    ).rejects.toThrow(/downgrade/);
  });

  it("allows a same-host HTTP to HTTPS upgrade and rejects userinfo before lookup", async () => {
    const from = new URL("http://example.test/a");
    const approved = new URL("http://example.test/");
    expect(isAllowedRedirect(from, new URL("https://example.test/a"), approved)).toBe(true);
    expect(isAllowedRedirect(from, new URL("https://other.test/a"), approved)).toBe(false);
    let lookups = 0;
    const runtime = {
      ...productionRuntime,
      lookup() {
        lookups += 1;
        return Promise.resolve([{ address: "93.184.216.34" as const, family: 4 as const }]);
      },
    };
    await expect(
      validateRedirectUrl(from, "https://user:secret@example.test/a", approved, "test", runtime),
    ).rejects.toThrow(/credentials/);
    expect(lookups).toBe(0);
  });
});

describe("output paths", () => {
  it("rejects output inside the repository root", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "wc-repo-"));
    await expect(resolveSafeOutputDir(path.join(repo, "out"), repo)).rejects.toThrow(
      /inside the source repository/,
    );
  });

  it("rejects output inside any git working tree and symlink parents", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "wc-git-"));
    await fs.mkdir(path.join(repo, ".git"));
    const other = await fs.mkdtemp(path.join(os.tmpdir(), "wc-other-"));
    await expect(resolveSafeOutputDir(path.join(repo, "out"), other)).rejects.toThrow(/Git working tree/);
    const link = path.join(os.tmpdir(), `wc-link-${Date.now()}`);
    await fs.symlink(repo, link);
    await expect(resolveSafeOutputDir(path.join(link, "out"), other)).rejects.toThrow(/symlink|Git working tree/);
    await expect(fs.access(path.join(repo, "out"))).rejects.toThrow();
    await fs.unlink(link);
  });

  it("does not follow a symlink leaf or overwrite an existing file", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wc-leaf-"));
    const secret = path.join(os.tmpdir(), `wc-secret-${Date.now()}`);
    await fs.writeFile(secret, "original-secret");
    const link = path.join(root, "pages.json");
    await fs.symlink(secret, link);
    await expect(safeWriteFile(link, "overwritten", root)).rejects.toThrow(/Symlink/);
    await expect(fs.readFile(secret, "utf8")).resolves.toBe("original-secret");
    const existing = path.join(root, "keep.txt");
    await fs.writeFile(existing, "keep-me");
    await expect(safeWriteFile(existing, "changed", root)).rejects.toThrow(/overwrite/);
    await expect(fs.readFile(existing, "utf8")).resolves.toBe("keep-me");
  });

  it("blocks traversal joins", () => {
    const base = path.join(os.tmpdir(), "wc-out");
    expect(() => safeJoinOutput(base, "..", "etc", "passwd")).toThrow(/traversal/);
  });
});
