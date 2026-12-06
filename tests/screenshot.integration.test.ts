import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer } from "./helpers/fixture-server.js";
import { runCapture } from "../src/run-capture.js";
import { fixtureRuntime } from "./helpers/fixture-runtime.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("screenshot capture", () => {
  let server: Awaited<ReturnType<typeof startFixtureServer>>;
  let outputDir: string;

  beforeAll(async () => {
    server = await startFixtureServer();
    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "website-capture-shot-"));
  });

  afterAll(async () => {
    await server.close();
  });

  it("writes PNG screenshots for desktop, tablet, and mobile", async () => {
    await runCapture(
      {
      targetUrl: server.baseUrl,
      outputDir,
      inventoryOnly: false,
      wordpressExport: null,
      allowPages: null,
      pageLimit: 1,
      maxDepth: 0,
      timeoutMs: 30_000,
      requestIntervalMs: 0,
      viewports: ["desktop", "tablet", "mobile"],
      maxResponseBytes: 2 * 1024 * 1024,
      maxAssetBytes: 2 * 1024 * 1024,
      maxConcurrent: 1,
      repoRoot: REPO_ROOT,
      },
      fixtureRuntime(),
    );

    const pages = JSON.parse(
      await fs.readFile(path.join(outputDir, "inventory", "pages.json"), "utf8"),
    ) as { captureStatus: string; errors: string[]; originalUrl: string }[];
    const captured = pages.filter((p) => p.captureStatus === "captured");
    expect(captured.length, JSON.stringify(pages, null, 2)).toBeGreaterThan(0);

    for (const viewport of ["desktop", "tablet", "mobile"]) {
      const files = await fs.readdir(path.join(outputDir, "screenshots", viewport));
      expect(files.some((f) => f.endsWith(".png")), viewport).toBe(true);
    }

    const rendered = await fs.readdir(path.join(outputDir, "rendered-pages"));
    expect(rendered.some((f) => f.endsWith(".html.txt"))).toBe(true);
  }, 120_000);
});