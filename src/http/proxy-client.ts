import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import type { PinnedResponse } from "./pinned-request.js";

const USER_AGENT = "website-capture/0.1.0 (+https://github.com/dealer-tech-pros/website-capture)";

function collect(
  res: http.IncomingMessage,
  maxBytes: number,
  timeoutMs: number,
  startedAt: number,
): Promise<PinnedResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.destroy(err);
      reject(err);
    };
    const remaining = Math.max(1, timeoutMs - (Date.now() - startedAt));
    const timer = setTimeout(() => fail(new Error(`Request timed out after ${timeoutMs}ms`)), remaining);
    const chunks: Buffer[] = [];
    let total = 0;
    res.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new Error(`Response size limit exceeded (${maxBytes} bytes)`));
        return;
      }
      chunks.push(chunk);
    });
    res.on("end", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
    });
    res.on("error", (err: Error) => fail(err));
  });
}

function httpViaProxy(
  target: URL,
  proxy: URL,
  method: "GET" | "HEAD",
  timeoutMs: number,
  maxBytes: number,
): Promise<PinnedResponse> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: proxy.hostname,
        port: Number(proxy.port),
        method,
        path: target.href,
        headers: {
          Host: target.host,
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          Connection: "close",
        },
        agent: false,
      },
      (res) => {
        clearTimeout(timer);
        if (method === "HEAD") {
          res.resume();
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.alloc(0) });
          return;
        }
        collect(res, maxBytes, timeoutMs, startedAt).then(resolve, reject);
      },
    );
    const timer = setTimeout(() => {
      const err = new Error(`Request timed out after ${timeoutMs}ms`);
      req.destroy(err);
    }, timeoutMs);
    req.on("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
    req.end();
  });
}

function connectTunnel(target: URL, proxy: URL, timeoutMs: number): Promise<tls.TLSSocket> {
  const port = target.port === "" ? 443 : Number(target.port);
  const authority = `${target.hostname}:${String(port)}`;
  return new Promise((resolve, reject) => {
    const socket = net.connect({
      host: proxy.hostname,
      port: Number(proxy.port),
      family: net.isIP(proxy.hostname) === 6 ? 6 : 4,
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const fail = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    socket.once("error", (err: Error) => fail(err));
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const marker = buffered.indexOf("\r\n\r\n");
      if (marker === -1) return;
      socket.off("data", onData);
      clearTimeout(timer);
      const header = buffered.subarray(0, marker).toString("utf8");
      const status = header.split("\r\n")[0] ?? "";
      if (!/^HTTP\/1\.[01] 200\b/.test(status)) {
        socket.destroy();
        reject(new Error(`Egress proxy rejected CONNECT: ${status}`));
        return;
      }
      const rest = buffered.subarray(marker + 4);
      const tlsOptions: tls.ConnectionOptions = {
        socket,
        ALPNProtocols: ["http/1.1"],
      };
      if (!net.isIP(target.hostname)) {
        tlsOptions.servername = target.hostname;
      }
      const secure = tls.connect(tlsOptions, () => resolve(secure));
      if (rest.length > 0) {
        secure.unshift(rest);
      }
      secure.once("error", (err: Error) => reject(err));
    };
    socket.on("data", onData);
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  });
}

function httpsViaProxy(
  target: URL,
  proxy: URL,
  method: "GET" | "HEAD",
  timeoutMs: number,
  maxBytes: number,
): Promise<PinnedResponse> {
  const startedAt = Date.now();
  return connectTunnel(target, proxy, timeoutMs).then(
    (socket) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            method,
            host: target.hostname,
            port: target.port === "" ? 443 : Number(target.port),
            path: `${target.pathname}${target.search}`,
            headers: {
              Host: target.host,
              "User-Agent": USER_AGENT,
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              Connection: "close",
            },
            createConnection: () => socket,
            agent: false,
          },
          (res) => {
            if (method === "HEAD") {
              res.resume();
              socket.end();
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.alloc(0) });
              return;
            }
            collect(res, maxBytes, timeoutMs, startedAt).then(resolve, reject);
          },
        );
        req.on("error", (err: Error) => reject(err));
        req.end();
      }),
  );
}

export function requestThroughProxy(options: {
  target: URL;
  proxy: URL;
  method: "GET" | "HEAD";
  timeoutMs: number;
  maxBytes: number;
}): Promise<PinnedResponse> {
  if (options.target.protocol === "http:") {
    return httpViaProxy(options.target, options.proxy, options.method, options.timeoutMs, options.maxBytes);
  }
  return httpsViaProxy(options.target, options.proxy, options.method, options.timeoutMs, options.maxBytes);
}
