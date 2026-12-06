export function normalizeUrlForCrawl(urlString: string, base?: URL): string {
  let url: URL;
  try {
    url = base ? new URL(urlString, base.href) : new URL(urlString);
  } catch {
    return urlString;
  }
  url.hash = "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url.href;
}

export function urlId(normalizedUrl: string): string {
  return Buffer.from(normalizedUrl).toString("base64url");
}

export function matchesAllowlist(normalizedUrl: string, allowPages: string[] | null): boolean {
  if (!allowPages || allowPages.length === 0) {
    return true;
  }
  return allowPages.some((entry) => normalizeUrlForCrawl(entry) === normalizedUrl);
}