import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer } from "./helpers/fixture-server.js";
import { runCapture } from "../src/run-capture.js";
import { fixtureRuntime } from "./helpers/fixture-runtime.js";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("inventory integration (fixture server)", () => {
  let server: Awaited<ReturnType<typeof startFixtureServer>>;
  let outputDir: string;

  beforeAll(async () => {
    server = await startFixtureServer();
    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "website-capture-test-"));
  });

  afterAll(async () => {
    await server.close();
  });

  it("discovers pages, assets, and writes inventory", async () => {
    await runCapture({
      targetUrl: server.baseUrl,
      outputDir,
      inventoryOnly: true,
      wordpressExport: null,
      allowPages: null,
      pageLimit: 20,
      maxDepth: 3,
      timeoutMs: 10_000,
      requestIntervalMs: 0,
      viewports: ["desktop"],
      maxResponseBytes: 2 * 1024 * 1024,
      maxAssetBytes: 2 * 1024 * 1024,
      maxConcurrent: 1,
      repoRoot: REPO_ROOT,
    }, fixtureRuntime());

    const pages = JSON.parse(
      await fs.readFile(path.join(outputDir, "inventory", "pages.json"), "utf8"),
    ) as { normalizedUrl: string; captureStatus: string }[];

    const urls = pages.map((p) => new URL(p.normalizedUrl).pathname).sort();
    expect(urls).toContain("/");
    expect(urls).toContain("/about");
    expect(urls).toContain("/contact");

    const assets = JSON.parse(
      await fs.readFile(path.join(outputDir, "inventory", "assets.json"), "utf8"),
    ) as { downloaded: boolean; originalUrl: string }[];

    const hero = assets.find((a) => a.originalUrl.includes("hero.png"));
    expect(hero?.downloaded).toBe(true);

    const svg = assets.find((a) => a.originalUrl.includes("icon.svg"));
    expect(svg?.downloaded).toBe(false);
    expect(assets.some((a) => a.originalUrl.includes("lazy.png"))).toBe(true);
    expect(assets.some((a) => a.originalUrl.includes("hero-2x.png"))).toBe(true);

    await expect(
      fs.stat(path.join(outputDir, "inventory", "capture-report.md")),
    ).resolves.toBeDefined();
  });
});