import robotsParser from "robots-parser";
import { safeFetch, type SafeFetchOptions } from "../http/safe-fetch.js";

export interface RobotsResult {
  parser: ReturnType<typeof robotsParser> | null;
  sitemaps: string[];
}

export async function loadRobots(
  origin: URL,
  fetchOptions: Omit<SafeFetchOptions, "approvedOrigin" | "context">,
): Promise<RobotsResult> {
  const robotsUrl = new URL("/robots.txt", origin).href;
  try {
    const result = await safeFetch(robotsUrl, {
      ...fetchOptions,
      approvedOrigin: origin,
      context: "robots.txt",
    });
    if (result.status >= 400) {
      return { parser: null, sitemaps: [] };
    }
    const text = result.body.toString("utf8");
    const parser = robotsParser(robotsUrl, text);
    return { parser, sitemaps: parser.getSitemaps() };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("Request budget exhausted")) throw err;
    return { parser: null, sitemaps: [] };
  }
}

export function isAllowedByRobots(
  robots: ReturnType<typeof robotsParser> | null,
  url: string,
): boolean {
  if (!robots) return true;
  return robots.isAllowed(url, "website-capture") ?? true;
}
