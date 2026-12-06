import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { ResolvedAddress } from "../security/dns.js";

export interface PinnedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export function headerValue(headers: http.IncomingHttpHeaders, name: string): string | null {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function pinnedLookup(pinned: ResolvedAddress): NonNullable<http.RequestOptions["lookup"]> {
  return (_hostname, options, callback) => {
    if (typeof options === "object" && options.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

export interface PinnedRequestOptions {
  url: URL;
  method: "GET" | "HEAD";
  pinned: ResolvedAddress;
  timeoutMs: number;
  maxBytes: number;
}

/**
 * HTTP(S) request whose TCP destination is the address already validated.
 * The URL hostname is preserved for Host and TLS server name verification.
 * The timer stays armed until the body finishes or fails.
 */
export function performPinnedRequest(options: PinnedRequestOptions): Promise<PinnedResponse> {
  const { url, method, pinned, timeoutMs, maxBytes } = options;
  const isHttps = url.protocol === "https:";
  const lib = isHttps ? https : http;
  const port = url.port === "" ? (isHttps ? 443 : 80) : Number(url.port);
  const requestOptions: https.RequestOptions = {
    protocol: url.protocol,
    hostname: url.hostname,
    port,
    path: `${url.pathname}${url.search}`,
    method,
    headers: {
      Host: url.host,
      "User-Agent": "website-capture/0.1.0 (+https://github.com/dealer-tech-pros/website-capture)",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Connection: "close",
    },
    lookup: pinnedLookup(pinned),
    agent: false,
  };
  if (!net.isIP(url.hostname)) {
    requestOptions.servername = url.hostname;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let response: http.IncomingMessage | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const fail = (err: Error) => {
      finish(() => reject(err));
    };
    const timer = setTimeout(() => {
      const err = new Error(`Request timed out after ${timeoutMs}ms`);
      response?.destroy(err);
      req.destroy(err);
      fail(err);
    }, timeoutMs);

    const req = lib.request(requestOptions, (res) => {
      response = res;
      if (method === "HEAD") {
        res.resume();
        finish(() =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.alloc(0) }),
        );
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          const err = new Error(`Response size limit exceeded (${maxBytes} bytes)`);
          res.destroy(err);
          req.destroy(err);
          fail(err);
        } else {
          chunks.push(chunk);
        }
      });
      res.on("end", () => {
        finish(() =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      });
      res.on("error", (err: Error) => fail(err));
    });
    req.on("error", (err: Error) => fail(err));
    req.end();
  });
}
