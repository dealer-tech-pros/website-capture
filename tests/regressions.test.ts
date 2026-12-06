import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { downloadRasterAsset } from "../src/assets/download.js";
import { validateRasterBytes } from "../src/assets/raster.js";
import { discoverSitemapUrls } from "../src/discovery/sitemap.js";
import { RequestBudget } from "../src/http/request-budget.js";
import { SafeFetchError, safeFetch } from "../src/http/safe-fetch.js";
import { MAX_SITEMAP_DEPTH } from "../src/limits.js";
import { startEgressProxy } from "../src/proxy/egress-proxy.js";
import type { Runtime } from "../src/security/dns.js";
import { assertPublicIp } from "../src/security/ip-policy.js";
import { hasIpv4DefaultRoute } from "../src/security/isolation.js";
import { runCapture } from "../src/run-capture.js";
import type { BlockedRequest, CaptureOptions } from "../src/types.js";
import { fixtureRuntime } from "./helpers/fixture-runtime.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listen(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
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

function directRuntime(assertAddress: Runtime["assertAddress"], lookup: Runtime["lookup"]): Runtime {
  return { directConnect: true, assertBoundary: () => Promise.resolve(), assertAddress, lookup };
}

describe("connection pinning and redirects", () => {
  it("connects only to the address returned by the validating lookup", async () => {
    let lookups = 0;
    const hits = { one: 0 };
    const first = http.createServer((_req, res) => {
      hits.one += 1;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("one");
    });
    await new Promise<void>((resolve, reject) => {
      first.once("error", reject);
      first.listen(0, "127.0.0.1", resolve);
    });
    const port = (first.address() as net.AddressInfo).port;
    const runtime = directRuntime(
      (ip) => {
        if (ip === "127.0.0.1") return;
        assertPublicIp(ip, "pin");
      },
      () => {
        lookups += 1;
        if (lookups === 1) return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
        return Promise.resolve([{ address: "10.255.255.1", family: 4 }]);
      },
    );
    const result = await safeFetch(`http://pin.test:${port}/`, {
      timeoutMs: 2000,
      maxBytes: 1000,
      approvedOrigin: new URL(`http://pin.test:${port}/`),
      context: "pin",
      runtime,
      budget: new RequestBudget(5, 0),
      egressProxy: null,
    });
    expect(result.body.toString()).toBe("one");
    expect(lookups).toBe(1);
    expect(hits.one).toBe(1);
    await new Promise<void>((resolve, reject) => first.close((err) => (err ? reject(err) : resolve())));
  });

  it("follows same-host HTTP to HTTPS only until the pinned address is rejected", async () => {
    const seen: string[] = [];
    const server = await listen((req, res) => {
      seen.push(req.url ?? "");
      res.writeHead(302, { Location: "https://fixture.local/secret" });
      res.end();
    });
    let lookups = 0;
    const runtime = directRuntime(
      (ip, context) => {
        if (ip === "127.0.0.1") return;
        assertPublicIp(ip, context);
      },
      () => {
        lookups += 1;
        if (lookups === 1) return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
        return Promise.resolve([{ address: "10.0.0.1", family: 4 }]);
      },
    );
    const origin = new URL(`http://fixture.local:${server.port}/`);
    const error = await safeFetch(origin.href, {
      timeoutMs: 2000,
      maxBytes: 1000,
      approvedOrigin: origin,
      context: "upgrade",
      runtime,
      budget: new RequestBudget(5, 0),
      egressProxy: null,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SafeFetchError);
    expect((error as SafeFetchError).message).toMatch(/Blocked network destination/);
    expect((error as SafeFetchError).redirectChain).toHaveLength(1);
    expect(seen).toEqual(["/"]);
    expect(lookups).toBe(2);
    await server.close();
  });

  it("rejects redirect credentials without a lookup", async () => {
    const server = await listen((_req, res) => {
      res.writeHead(302, { Location: "https://user:secret@example.test/a" });
      res.end();
    });
    let lookups = 0;
    const runtime = directRuntime(
      (ip) => {
        if (ip === "127.0.0.1") return;
        assertPublicIp(ip, "creds");
      },
      () => {
        lookups += 1;
        return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
      },
    );
    const origin = new URL(`http://127.0.0.1:${server.port}/`);
    await expect(
      safeFetch(origin.href, {
        timeoutMs: 2000,
        maxBytes: 1000,
        approvedOrigin: origin,
        context: "creds",
        runtime,
        budget: new RequestBudget(5, 0),
        egressProxy: null,
      }),
    ).rejects.toThrow(/credentials/);
    expect(lookups).toBe(0);
    await server.close();
  });
});

describe("response limits", () => {
  it("aborts when the body stalls after the first byte", async () => {
    const server = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.write("x");
    });
    const runtime = fixtureRuntime();
    const origin = new URL(`http://127.0.0.1:${server.port}/`);
    const started = Date.now();
    await expect(
      safeFetch(origin.href, {
        timeoutMs: 300,
        maxBytes: 100_000,
        approvedOrigin: origin,
        context: "timeout",
        runtime,
        budget: new RequestBudget(2, 0),
        egressProxy: null,
      }),
    ).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(1000);
    await server.close();
  });

  it("stops reading when the response exceeds the size limit", async () => {
    const server = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(Buffer.alloc(50_000, 1));
    });
    const origin = new URL(`http://127.0.0.1:${server.port}/`);
    await expect(
      safeFetch(origin.href, {
        timeoutMs: 2000,
        maxBytes: 2500,
        approvedOrigin: origin,
        context: "size",
        runtime: fixtureRuntime(),
        budget: new RequestBudget(2, 0),
        egressProxy: null,
      }),
    ).rejects.toThrow(/Response size limit exceeded \(2500 bytes\)/);
    await server.close();
  });
});

describe("sitemap policy", () => {
  it("does not fetch off-site or non-public sitemap targets and stops cycles", async () => {
    const sinkHits = { n: 0 };
    const sink = await listen((req, res) => {
      sinkHits.n += 1;
      res.end(req.url ?? "");
    });
    let cycleHits = 0;
    const originBox = { port: 0 };
    const originServer = await listen((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/cycle.xml") {
        cycleHits += 1;
        res.setHeader("Content-Type", "application/xml");
        res.end(
          `<?xml version="1.0"?><sitemapindex><sitemap><loc>http://127.0.0.1:${originBox.port}/cycle.xml</loc></sitemap></sitemapindex>`,
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    originBox.port = originServer.port;
    const origin = new URL(`http://127.0.0.1:${originServer.port}/`);
    const blocked: BlockedRequest[] = [];
    const urls = await discoverSitemapUrls(
      origin,
      {
        timeoutMs: 2000,
        maxBytes: 100_000,
        runtime: fixtureRuntime(),
        budget: new RequestBudget(20, 0),
        egressProxy: null,
      },
      [
        `http://0.0.0.0:${sink.port}/nested.xml`,
        `http://93.184.216.34/off-origin.xml`,
        `http://127.0.0.1:${originServer.port}/cycle.xml`,
      ],
      blocked,
    );
    expect(sinkHits.n).toBe(0);
    expect(cycleHits).toBe(1);
    expect(urls).toEqual([]);
    expect(blocked.some((entry) => entry.url.includes("0.0.0.0"))).toBe(true);
    expect(blocked.some((entry) => entry.url.includes("93.184.216.34"))).toBe(true);
    await sink.close();
    await originServer.close();
  });

  it("stops sitemap index recursion at the depth limit", async () => {
    const hits = { n: 0 };
    const depthBox = { port: 0 };
    const server = await listen((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const level = Number(url.pathname.replace("/s", "").replace(".xml", ""));
      if (!Number.isInteger(level)) {
        res.writeHead(404);
        res.end();
        return;
      }
      hits.n += 1;
      const next = level + 1;
      res.setHeader("Content-Type", "application/xml");
      res.end(
        `<?xml version="1.0"?><sitemapindex><sitemap><loc>http://127.0.0.1:${depthBox.port}/s${next}.xml</loc></sitemap></sitemapindex>`,
      );
    });
    depthBox.port = server.port;
    const origin = new URL(`http://127.0.0.1:${server.port}/`);
    await discoverSitemapUrls(
      origin,
      {
        timeoutMs: 2000,
        maxBytes: 100_000,
        runtime: fixtureRuntime(),
        budget: new RequestBudget(30, 0),
        egressProxy: null,
      },
      [`http://127.0.0.1:${server.port}/s0.xml`],
      [],
    );
    expect(hits.n).toBeLessThanOrEqual(MAX_SITEMAP_DEPTH + 1);
    expect(hits.n).toBeGreaterThan(0);
    await server.close();
  });
});

describe("raster bytes", () => {
  it("rejects HTML and oversized images and stores a valid PNG only after validation", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "wc-raster-"));
    const png = await fs.readFile(path.join(import.meta.dirname, "fixtures", "mini-site", "hero.png"));
    const server = await listen((req, res) => {
      if (req.url === "/html.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end("<html><script>alert(1)</script></html>");
        return;
      }
      if (req.url === "/ok.png") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(png);
        return;
      }
      if (req.url === "/big.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(pngWithSize(9000, 10));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const origin = new URL(`http://127.0.0.1:${server.port}/`);
    const base = {
      timeoutMs: 2000,
      maxBytes: 100_000,
      runtime: fixtureRuntime(),
      budget: new RequestBudget(10, 0),
      egressProxy: null,
    };
    const htmlAsset = await downloadRasterAsset(
      `${origin.href}html.png`,
      root,
      origin,
      origin.href,
      base,
      [],
    );
    expect(htmlAsset.downloaded).toBe(false);
    await expect(fs.readdir(path.join(root, "untrusted-assets"))).rejects.toThrow();

    const ok = await downloadRasterAsset(`${origin.href}ok.png`, root, origin, origin.href, base, []);
    expect(ok.downloaded).toBe(true);
    expect(ok.detectedType).toBe("image/png");
    const stored = await fs.readFile(path.join(root, ok.localFilename ?? ""));
    expect(validateRasterBytes(stored).type).toBe("png");

    const big = await downloadRasterAsset(`${origin.href}big.png`, root, origin, origin.href, base, []);
    expect(big.downloaded).toBe(false);
    expect(big.errors.join(" ")).toMatch(/dimensions/i);
    await server.close();
  });
});

describe("production egress proxy", () => {
  it("does not connect to a private destination", async () => {
    const hits = { n: 0 };
    const sink = await listen((_req, res) => {
      hits.n += 1;
      res.end("sink");
    });
    const proxy = await startEgressProxy("127.0.0.1", 0);
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("proxy port");
    const response = await fetch(`http://127.0.0.1:${address.port}/`, {
      method: "GET",
      headers: { Host: "proxy" },
    }).catch(() => null);
    void response;
    const proxied = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: address.port,
          method: "GET",
          path: `http://127.0.0.1:${sink.port}/secret`,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(proxied).toMatch(/Unsupported port|Blocked/);
    expect(hits.n).toBe(0);
    const privatePort80 = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: address.port,
          method: "GET",
          path: "http://10.0.0.1:80/secret",
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(privatePort80).toMatch(/Blocked network destination/);
    await new Promise<void>((resolve, reject) => proxy.close((err) => (err ? reject(err) : resolve())));
    await sink.close();
  });
});

describe("live capture boundary", () => {
  const servers: { close: () => Promise<void> }[] = [];
  afterAll(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it("fails closed on a host with a direct route and does not touch the fixture", async () => {
    expect(hasIpv4DefaultRoute()).toBe(true);
    const hits = { n: 0 };
    const server = await listen((_req, res) => {
      hits.n += 1;
      res.end("nope");
    });
    servers.push(server);
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-boundary-"));
    process.env.WEBSITE_CAPTURE_ISOLATED = "1";
    process.env.WEBSITE_CAPTURE_FIXTURE_MODE = "1";
    process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER = "1";
    const options: CaptureOptions = {
      targetUrl: `http://127.0.0.1:${server.port}/`,
      outputDir,
      inventoryOnly: true,
      wordpressExport: null,
      allowPages: null,
      pageLimit: 2,
      maxDepth: 1,
      timeoutMs: 2000,
      requestIntervalMs: 0,
      viewports: ["desktop"],
      maxResponseBytes: 100_000,
      maxAssetBytes: 100_000,
      maxConcurrent: 1,
      repoRoot: REPO_ROOT,
      egressProxy: `http://127.0.0.1:${server.port}`,
    };
    await expect(runCapture(options)).rejects.toThrow(/Live capture is disabled/);
    expect(hits.n).toBe(0);
    delete process.env.WEBSITE_CAPTURE_ISOLATED;
    delete process.env.WEBSITE_CAPTURE_FIXTURE_MODE;
    delete process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER;
  });
});

function pngWithSize(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const type = Buffer.from("IHDR");
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([type, ihdr])) >>> 0, 0);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13, 0);
  return Buffer.concat([signature, length, type, ihdr, checksum]);
}
