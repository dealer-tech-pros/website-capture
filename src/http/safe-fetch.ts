import { MAX_REDIRECTS } from "../limits.js";
import { requestThroughProxy } from "./proxy-client.js";
import { headerValue, performPinnedRequest } from "./pinned-request.js";
import type { RequestBudget } from "./request-budget.js";
import type { Runtime } from "../security/dns.js";
import { assertEgressProxy } from "../security/isolation.js";
import { pinDestination, validateRedirectUrl, validateTargetUrl } from "../security/url-policy.js";
import type { RedirectHop } from "../types.js";

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  headers: { get(name: string): string | null };
  body: Buffer;
  redirectChain: RedirectHop[];
}

export interface SafeFetchOptions {
  timeoutMs: number;
  maxBytes: number;
  approvedOrigin: URL;
  context: string;
  runtime: Runtime;
  budget: RequestBudget;
  egressProxy: string | null;
}

class HeaderMap {
  constructor(private readonly headers: Record<string, string | string[] | undefined>) {}

  get(name: string): string | null {
    return headerValue(this.headers, name);
  }
}

export class SafeFetchError extends Error {
  constructor(
    message: string,
    readonly redirectChain: RedirectHop[],
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

/**
 * GET with manual redirects. Each hop is checked again, and a direct connection
 * uses only the address returned by that hop's lookup. The deadline covers the body.
 * GET is not a guarantee against server-side changes.
 */
export async function safeFetch(urlString: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  let current = await validateTargetUrl(urlString, options.context, options.runtime);
  const redirectChain: RedirectHop[] = [];
  const proxy = options.runtime.directConnect || !options.egressProxy ? null : assertEgressProxy(options.egressProxy);
  if (!options.runtime.directConnect && !proxy) {
    throw new SafeFetchError(
      "Live capture requires the isolated egress proxy. Direct connections are not used.",
      redirectChain,
    );
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await options.budget.acquire(options.context);
    try {
      const response = options.runtime.directConnect
        ? await performPinnedRequest({
            url: current,
            method: "GET",
            pinned: await pinDestination(current, options.context, options.runtime),
            timeoutMs: options.timeoutMs,
            maxBytes: options.maxBytes,
          })
        : await requestThroughProxy({
            target: current,
            proxy: proxy as URL,
            method: "GET",
            timeoutMs: options.timeoutMs,
            maxBytes: options.maxBytes,
          });

      if (response.status >= 300 && response.status < 400) {
        const location = headerValue(response.headers, "location");
        if (!location) {
          throw new SafeFetchError(`Redirect without Location header: ${current.href}`, redirectChain);
        }
        redirectChain.push({ url: current.href, status: response.status });
        if (hop === MAX_REDIRECTS) {
          throw new SafeFetchError("Too many redirects", redirectChain);
        }
        current = await validateRedirectUrl(
          current,
          location,
          options.approvedOrigin,
          options.context,
          options.runtime,
        );
        continue;
      }

      return {
        finalUrl: current.href,
        status: response.status,
        headers: new HeaderMap(response.headers),
        body: response.body,
        redirectChain,
      };
    } catch (err: unknown) {
      if (err instanceof SafeFetchError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new SafeFetchError(message, redirectChain);
    }
  }

  throw new SafeFetchError("Too many redirects", redirectChain);
}
