import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const FIXTURE_ROOT = path.join(import.meta.dirname, "..", "fixtures", "mini-site");

export interface FixtureServer {
  baseUrl: string;
  requests: () => string[];
  close: () => Promise<void>;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    seen.push(url.pathname);

    if (url.pathname === "/redirect") {
      res.writeHead(302, { Location: "/" });
      res.end();
      return;
    }

    if (url.pathname === "/robots.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("User-agent: *\nDisallow: /secret/\n");
      return;
    }

    if (url.pathname === "/sitemap.xml") {
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>http://127.0.0.1:PORT/contact</loc></url>
      </urlset>`.replace(/PORT/g, String((server.address() as { port: number }).port)));
      return;
    }

    let filePath = path.join(FIXTURE_ROOT, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
    if (!filePath.endsWith(".html") && !filePath.includes(".")) {
      filePath = `${filePath}.html`;
    }

    if (!filePath.startsWith(FIXTURE_ROOT)) {
      res.writeHead(403);
      res.end();
      return;
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }

    const ext = path.extname(filePath);
    const type =
      ext === ".png" ? "image/png" : ext === ".jpg" ? "image/jpeg" : "text/html; charset=utf-8";
    res.writeHead(200, { "Content-Type": type });
    res.end(fs.readFileSync(filePath));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind fixture server");
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}/`,
    requests: () => [...seen],
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}