import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runCapture } from "../src/run-capture.js";
import type { CaptureOptions, PageRecord } from "../src/types.js";
import { fixtureRuntime } from "./helpers/fixture-runtime.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function serve(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("no port");
      resolve({
        port: addr.port,
        close: () => new Promise((done, reject) => server.close((err) => (err ? reject(err) : done()))),
      });
    });
  });
}

function options(targetUrl: string, outputDir: string, extra: Partial<CaptureOptions> = {}): CaptureOptions {
  return {
    targetUrl,
    outputDir,
    inventoryOnly: true,
    wordpressExport: null,
    allowPages: null,
    pageLimit: 10,
    maxDepth: 2,
    timeoutMs: 2000,
    requestIntervalMs: 0,
    viewports: ["desktop"],
    maxResponseBytes: 100_000,
    maxAssetBytes: 100_000,
    maxConcurrent: 1,
    repoRoot: REPO_ROOT,
    ...extra,
  };
}

describe("crawl restrictions", () => {
  it("records a robots-disallowed seed and does not fetch linked pages", async () => {
    const hits: string[] = [];
    const server = await serve((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/robots.txt") {
        res.end("User-agent: *\nDisallow: /\n");
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end('<a href="/about">About</a>');
    });
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-robots-"));
    await runCapture(options(`http://127.0.0.1:${server.port}/`, outputDir), fixtureRuntime());
    const pages = JSON.parse(await fs.readFile(path.join(outputDir, "inventory", "pages.json"), "utf8")) as PageRecord[];
    expect(pages).toHaveLength(1);
    expect(pages[0]?.captureStatus).toBe("skipped");
    expect(hits.filter((hit) => hit === "/")).toEqual([]);
    expect(hits.some((hit) => hit.startsWith("/about"))).toBe(false);
    await server.close();
  });

  it("does not fetch the seed or its links when the allowlist omits the seed", async () => {
    const hits: string[] = [];
    const server = await serve((req, res) => {
      hits.push(req.url ?? "");
      res.setHeader("Content-Type", "text/html");
      res.end('<a href="/about">About</a>');
    });
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-allow-"));
    const target = `http://127.0.0.1:${server.port}/`;
    await runCapture(
      options(target, outputDir, { allowPages: [`http://127.0.0.1:${server.port}/only-this`] }),
      fixtureRuntime(),
    );
    expect(hits.filter((hit) => hit === "/" || hit.startsWith("/about"))).toEqual([]);
    expect(hits.some((hit) => hit.startsWith("/only-this"))).toBe(true);
    await server.close();
  });

  it("does not request admin-ajax and spaces asset requests", async () => {
    const times: number[] = [];
    const server = await serve((req, res) => {
      if (req.url === "/a.png" || req.url === "/b.png") times.push(Date.now());
      if (req.url === "/robots.txt" || req.url === "/sitemap.xml" || req.url === "/sitemap_index.xml") {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.url === "/a.png" || req.url === "/b.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(Buffer.from("not-a-png"));
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end('<a href="/admin-ajax.php">ajax</a><img src="/a.png"><img src="/b.png">');
    });
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-pace-"));
    await runCapture(
      options(`http://127.0.0.1:${server.port}/`, outputDir, { requestIntervalMs: 150, pageLimit: 1, maxDepth: 0 }),
      fixtureRuntime(),
    );
    const blocked = JSON.parse(
      await fs.readFile(path.join(outputDir, "inventory", "blocked-requests.json"), "utf8"),
    ) as { url: string }[];
    expect(blocked.some((entry) => entry.url.includes("admin-ajax.php"))).toBe(true);
    expect(times.length).toBe(2);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(150);
    await server.close();
  });

  it("stops when the shared request budget is exhausted", async () => {
    let hits = 0;
    const server = await serve((req, res) => {
      hits += 1;
      if (req.url === "/robots.txt") {
        res.end("User-agent: *\nAllow: /\n");
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end("<p>page</p>");
    });
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-budget-"));
    await runCapture(options(`http://127.0.0.1:${server.port}/`, outputDir, { maxRequests: 1 }), fixtureRuntime());
    expect(hits).toBe(1);
    await server.close();
  });
});
