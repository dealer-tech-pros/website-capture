import { validateRedirectUrl, validateTargetUrl } from "../security/url-policy.js";
import type { RedirectHop } from "../types.js";

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  headers: Headers;
  body: Buffer;
  redirectChain: RedirectHop[];
}

export interface SafeFetchOptions {
  timeoutMs: number;
  maxBytes: number;
  approvedOrigin: URL;
  context: string;
}

export async function safeFetch(
  urlString: string,
  options: SafeFetchOptions,
): Promise<SafeFetchResult> {
  await validateTargetUrl(urlString, options.context);

  let current = new URL(urlString);
  const redirectChain: RedirectHop[] = [];
  const maxRedirects = 10;

  for (let i = 0; i <= maxRedirects; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);

    let response: Response;
    try {
      response = await fetch(current.href, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "website-capture/0.1.0 (+https://github.com/dealer-tech-pros/website-capture)",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect without Location header: ${current.href}`);
      }
      redirectChain.push({ url: current.href, status: response.status });
      current = await validateRedirectUrl(
        current,
        location,
        options.approvedOrigin,
        options.context,
      );
      continue;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return {
        finalUrl: current.href,
        status: response.status,
        headers: response.headers,
        body: Buffer.alloc(0),
        redirectChain,
      };
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value as Uint8Array;
      if (value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > options.maxBytes) {
        throw new Error(`Response size limit exceeded (${options.maxBytes} bytes)`);
      }
      chunks.push(value);
    }

    return {
      finalUrl: current.href,
      status: response.status,
      headers: response.headers,
      body: Buffer.concat(chunks),
      redirectChain,
    };
  }

  throw new Error("Too many redirects");
}