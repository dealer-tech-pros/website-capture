import { resolveAndValidateHostname } from "./dns.js";

const BLOCKED_PATH_PATTERNS: RegExp[] = [
  /\/wp-admin(?:\/|$)/i,
  /\/wp-login\.php/i,
  /\/xmlrpc\.php/i,
  /\/wp-cron\.php/i,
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

export function isSameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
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

export async function validateTargetUrl(urlString: string, context: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    throw new Error(`Invalid URL: ${urlString}`);
  }
  assertHttpOrHttps(url);
  if (!url.hostname) {
    throw new Error(`URL missing hostname: ${urlString}`);
  }
  if (url.username || url.password) {
    throw new Error(`URL credentials are not allowed: ${urlString}`);
  }
  if (isBlockedPath(url)) {
    throw new Error(`Blocked path pattern: ${url.pathname}`);
  }
  await resolveAndValidateHostname(url.hostname, context);
  return url;
}

export async function validateRedirectUrl(
  from: URL,
  toString: string,
  approvedOrigin: URL,
  context: string,
): Promise<URL> {
  let to: URL;
  try {
    to = new URL(toString, from.href);
  } catch {
    throw new Error(`Invalid redirect URL: ${toString}`);
  }
  assertHttpOrHttps(to);
  if (!isSameOrigin(to, approvedOrigin)) {
    throw new Error(`Cross-origin redirect blocked: ${to.href}`);
  }
  if (isBlockedPath(to)) {
    throw new Error(`Blocked redirect path: ${to.pathname}`);
  }
  await resolveAndValidateHostname(to.hostname, `${context} redirect`);
  return to;
}