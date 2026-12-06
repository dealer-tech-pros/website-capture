import net from "node:net";
import { resolvePinnedAddress, type Runtime } from "./dns.js";
import { canonicalizeIp } from "./ip-policy.js";

const BLOCKED_PATH_PATTERNS: RegExp[] = [
  /\/wp-admin(?:\/|$)/i,
  /\/wp-login\.php/i,
  /\/xmlrpc\.php/i,
  /\/wp-cron\.php/i,
  /\/wp-json(?:\/|$)/i,
  /\/admin-ajax\.php/i,
  /\/wp-comments-post\.php/i,
  /\/admin(?:\/|$)/i,
  /\/login(?:\/|$)/i,
  /\/logout(?:\/|$)/i,
  /\/signin(?:\/|$)/i,
  /\/signout(?:\/|$)/i,
  /\/cart\/(?:add|update|remove)/i,
  /\/checkout(?:\/|$)/i,
  /\baction=(?:login|logout|register|delete|remove)/i,
];

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function assertHttpOrHttps(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Only HTTP and HTTPS URLs are allowed: ${url.href}`);
  }
}

export function assertNoCredentials(url: URL): void {
  if (url.username || url.password) {
    throw new Error(`URL credentials are not allowed: ${url.href}`);
  }
}

export function assertSupportedPort(url: URL): void {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (port !== 80 && port !== 443) {
    throw new Error(`Unsupported port ${String(port)}. v0.1.0 allows ports 80 and 443 only.`);
  }
}

export function isSameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
}

function isDefaultPort(url: URL): boolean {
  return (
    url.port === "" ||
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  );
}

/** Same hostname, no downgrade from the seed scheme, and only an HTTP to HTTPS upgrade across schemes. */
export function isApprovedSiteUrl(url: URL, seed: URL): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.hostname !== seed.hostname) return false;
  if (seed.protocol === "https:" && url.protocol !== "https:") return false;
  if (url.protocol === seed.protocol) {
    return url.port === seed.port;
  }
  if (seed.protocol === "http:" && url.protocol === "https:") {
    return isDefaultPort(url) || url.port === seed.port;
  }
  return false;
}

export function isAllowedRedirect(from: URL, to: URL, approvedOrigin: URL): boolean {
  if (to.username || to.password) return false;
  if (from.protocol === "https:" && to.protocol === "http:") return false;
  if (
    from.protocol === "http:" &&
    to.protocol === "https:" &&
    from.hostname === to.hostname &&
    to.hostname === approvedOrigin.hostname &&
    (isDefaultPort(to) || to.port === from.port)
  ) {
    return true;
  }
  return isSameOrigin(to, approvedOrigin);
}

export function isApprovedAssetUrl(url: URL, seed: URL, extraOrigins: readonly string[]): boolean {
  if (isApprovedSiteUrl(url, seed)) return true;
  for (const origin of extraOrigins) {
    let allowed: URL;
    try {
      allowed = new URL(origin);
    } catch {
      continue;
    }
    if (
      allowed.protocol === url.protocol &&
      allowed.hostname === url.hostname &&
      allowed.port === url.port
    ) {
      return true;
    }
  }
  return false;
}

export function isBlockedPath(url: URL): boolean {
  const pathAndQuery = `${url.pathname}${url.search}`;
  return BLOCKED_PATH_PATTERNS.some((re) => re.test(pathAndQuery));
}

export function assertNotStateChanging(method: string): void {
  if (STATE_CHANGING_METHODS.has(method.toUpperCase())) {
    throw new Error(`State-changing HTTP method blocked: ${method}`);
  }
}

function parseHttpUrl(urlString: string, base?: string): URL {
  let url: URL;
  try {
    url = base ? new URL(urlString, base) : new URL(urlString);
  } catch {
    throw new Error(`Invalid URL: ${urlString}`);
  }
  assertHttpOrHttps(url);
  if (!url.hostname) {
    throw new Error(`URL missing hostname: ${urlString}`);
  }
  return url;
}

function assertLiteralAddress(url: URL, context: string, runtime: Runtime): void {
  const canonical = canonicalizeIp(url.hostname);
  if (net.isIP(canonical)) {
    runtime.assertAddress(canonical, context);
  }
}

/**
 * Syntax, credential, port, path, and literal-address checks.
 * Hostname DNS is intentionally not performed here; the caller resolves once
 * and connects to that address.
 */
export function validateTargetUrl(
  urlString: string,
  context: string,
  runtime: Runtime,
): Promise<URL> {
  try {
    const url = parseHttpUrl(urlString);
    assertNoCredentials(url);
    if (!runtime.directConnect) assertSupportedPort(url);
    if (isBlockedPath(url)) {
      throw new Error(`Blocked path pattern: ${url.pathname}`);
    }
    assertLiteralAddress(url, context, runtime);
    return Promise.resolve(url);
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

export function validateRedirectUrl(
  from: URL,
  toString: string,
  approvedOrigin: URL,
  context: string,
  runtime: Runtime,
): Promise<URL> {
  try {
    const to = parseHttpUrl(toString, from.href);
    assertNoCredentials(to);
    if (!runtime.directConnect) assertSupportedPort(to);
    if (from.protocol === "https:" && to.protocol === "http:" && from.hostname === to.hostname) {
      throw new Error(`HTTPS downgrade blocked: ${to.href}`);
    }
    if (!isAllowedRedirect(from, to, approvedOrigin)) {
      throw new Error(`Cross-origin redirect blocked: ${to.href}`);
    }
    if (isBlockedPath(to)) {
      throw new Error(`Blocked redirect path: ${to.pathname}`);
    }
    assertLiteralAddress(to, `${context} redirect`, runtime);
    return Promise.resolve(to);
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

export async function pinDestination(
  url: URL,
  context: string,
  runtime: Runtime,
): Promise<Awaited<ReturnType<typeof resolvePinnedAddress>>> {
  return resolvePinnedAddress(url.hostname, context, runtime);
}
