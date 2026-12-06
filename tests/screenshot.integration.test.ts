import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer } from "./helpers/fixture-server.js";
import { runCapture } from "../src/run-capture.js";
import { checkBrowserIsolation } from "../src/security/isolation.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("screenshot capture (test override)", () => {
  let server: Awaited<ReturnType<typeof startFixtureServer>>;
  let outputDir: string;

  beforeAll(async () => {
    process.env.WEBSITE_CAPTURE_FIXTURE_MODE = "1";
    process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER = "1";
    server = await startFixtureServer();
    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "website-capture-shot-"));
  });

  afterAll(async () => {
    await server.close();
    delete process.env.WEBSITE_CAPTURE_FIXTURE_MODE;
    delete process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER;
  });

  it("requires isolation unless test override", () => {
    delete process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER;
    const status = checkBrowserIsolation();
    expect(status.ok).toBe(false);
    process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER = "1";
  });

  it("writes PNG screenshots for viewports", async () => {
    await runCapture({
      targetUrl: server.baseUrl,
      outputDir,
      inventoryOnly: false,
      wordpressExport: null,
      allowPages: null,
      pageLimit: 5,
      maxDepth: 1,
      timeoutMs: 30_000,
      requestIntervalMs: 0,
      viewports: ["desktop", "mobile"],
      maxResponseBytes: 2 * 1024 * 1024,
      maxAssetBytes: 2 * 1024 * 1024,
      maxConcurrent: 1,
      repoRoot: REPO_ROOT,
    });

    const pages = JSON.parse(
      await fs.readFile(path.join(outputDir, "inventory", "pages.json"), "utf8"),
    ) as { captureStatus: string; errors: string[]; originalUrl: string }[];
    const captured = pages.filter((p) => p.captureStatus === "captured");
    expect(captured.length, JSON.stringify(pages, null, 2)).toBeGreaterThan(0);

  const shotsDir = path.join(outputDir, "screenshots", "desktop");
    const files = await fs.readdir(shotsDir);
    expect(files.some((f) => f.endsWith(".png"))).toBe(true);

    const rendered = await fs.readdir(path.join(outputDir, "rendered-pages"));
    expect(rendered.some((f) => f.endsWith(".html.txt"))).toBe(true);
  }, 120_000);
});