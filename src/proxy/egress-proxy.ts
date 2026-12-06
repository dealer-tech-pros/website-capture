import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { PROXY_MAX_BODY_BYTES } from "../limits.js";
import { performPinnedRequest } from "../http/pinned-request.js";
import { productionRuntime, resolvePinnedAddress } from "../security/dns.js";
import { assertPublicIp } from "../security/ip-policy.js";
import { assertNoCredentials, assertSupportedPort, isBlockedPath } from "../security/url-policy.js";

function rejectSocket(socket: Duplex, status: number, message: string): void {
  const body = `${message}\n`;
  socket.end(
    `HTTP/1.1 ${String(status)} ${status === 403 ? "Forbidden" : "Bad Request"}\r\n` +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${String(Buffer.byteLength(body))}\r\n` +
      "Connection: close\r\n\r\n" +
      body,
  );
}

async function assertDestination(target: URL): Promise<{ address: string; family: 4 | 6 }> {
  assertNoCredentials(target);
  assertSupportedPort(target);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error("Only HTTP and HTTPS destinations are allowed");
  }
  if (isBlockedPath(target)) {
    throw new Error(`Blocked path pattern: ${target.pathname}`);
  }
  return resolvePinnedAddress(target.hostname, "egress-proxy", {
    ...productionRuntime,
    assertAddress: assertPublicIp,
  });
}

export function startEgressProxy(listenHost: string, listenPort: number): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { "Content-Type": "text/plain" });
          res.end("Method not allowed\n");
          return;
        }
        if (!req.url) {
          res.writeHead(400);
          res.end("Missing URL\n");
          return;
        }
        const target = new URL(req.url);
        const pinned = await assertDestination(target);
        const upstream = await performPinnedRequest({
          url: target,
          method: req.method === "HEAD" ? "HEAD" : "GET",
          pinned,
          timeoutMs: 60_000,
          maxBytes: PROXY_MAX_BODY_BYTES,
        });
        const headers: http.OutgoingHttpHeaders = { ...upstream.headers };
        delete headers["transfer-encoding"];
        delete headers.connection;
        headers["content-length"] = upstream.body.length;
        res.writeHead(upstream.status, headers);
        res.end(upstream.body);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Blocked";
        if (!res.headersSent) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end(`${message}\n`);
      }
    })();
  });

  server.on("connect", (req, clientSocket, head) => {
    void (async () => {
      try {
        const requestTarget = req.url ?? "";
        const [host, portText] = requestTarget.split(":");
        if (!host) {
          rejectSocket(clientSocket, 400, "CONNECT target is missing");
          return;
        }
        const port = portText ? Number(portText) : 443;
        const target = new URL(`https://${host}:${String(port)}/`);
        const pinned = await assertDestination(target);
        const upstream = net.connect({ host: pinned.address, port, family: pinned.family });
        const fail = (message: string) => {
          upstream.destroy();
          if (!clientSocket.destroyed) rejectSocket(clientSocket, 502, message);
        };
        upstream.once("error", (err: Error) => fail(err.message));
        upstream.once("connect", () => {
          clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          let transferred = 0;
          const watch = (chunk: Buffer) => {
            transferred += chunk.length;
            if (transferred > PROXY_MAX_BODY_BYTES) {
              upstream.destroy();
              clientSocket.destroy();
            }
          };
          upstream.on("data", watch);
          clientSocket.on("data", watch);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Blocked";
        rejectSocket(clientSocket, 403, message);
      }
    })();
  });

  server.requestTimeout = 60_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 64;

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, listenHost, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

function parseListen(argv: string[]): { host: string; port: number } {
  const index = argv.indexOf("--listen");
  const value = index >= 0 ? argv[index + 1] : "0.0.0.0:8080";
  if (!value) {
    throw new Error("--listen requires host:port");
  }
  const colon = value.lastIndexOf(":");
  if (colon <= 0) {
    throw new Error("--listen requires host:port");
  }
  const host = value.slice(0, colon);
  const port = Number(value.slice(colon + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("--listen port is invalid");
  }
  return { host, port };
}

const isProxyEntrypoint = Boolean(process.argv[1]?.includes(`${path.sep}egress-proxy.`));
if (isProxyEntrypoint) {
  const listen = parseListen(process.argv.slice(2));
  startEgressProxy(listen.host, listen.port)
    .then((server) => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : listen.port;
      console.log(`egress proxy listening on ${listen.host}:${String(port)}`);
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
