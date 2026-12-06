import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { startFixtureServer } from "./helpers/fixture-server.js";
import { runCapture } from "../src/run-capture.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("browser isolation gate", () => {
  it("fails closed for full capture without isolation", async () => {
    const prevUnsafe = process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER;
    const prevIso = process.env.WEBSITE_CAPTURE_ISOLATED;
    delete process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER;
    delete process.env.WEBSITE_CAPTURE_ISOLATED;
    process.env.WEBSITE_CAPTURE_FIXTURE_MODE = "1";

    const server = await startFixtureServer();
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-isolation-"));

    await expect(
      runCapture({
        targetUrl: server.baseUrl,
        outputDir,
        inventoryOnly: false,
        wordpressExport: null,
        allowPages: null,
        pageLimit: 2,
        maxDepth: 1,
        timeoutMs: 10_000,
        requestIntervalMs: 0,
        viewports: ["desktop"],
        maxResponseBytes: 2 * 1024 * 1024,
        maxAssetBytes: 2 * 1024 * 1024,
        maxConcurrent: 1,
        repoRoot: REPO_ROOT,
      }),
    ).rejects.toThrow(/isolation/i);

    await server.close();
    delete process.env.WEBSITE_CAPTURE_FIXTURE_MODE;
    if (prevUnsafe) process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER = prevUnsafe;
    if (prevIso) process.env.WEBSITE_CAPTURE_ISOLATED = prevIso;
  });
});