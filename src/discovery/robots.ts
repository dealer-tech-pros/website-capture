import robotsParser from "robots-parser";
import { safeFetch } from "../http/safe-fetch.js";

export async function loadRobots(
  origin: URL,
  timeoutMs: number,
  maxBytes: number,
): Promise<ReturnType<typeof robotsParser> | null> {
  const robotsUrl = new URL("/robots.txt", origin).href;
  try {
    const result = await safeFetch(robotsUrl, {
      timeoutMs,
      maxBytes,
      approvedOrigin: origin,
      context: "robots.txt",
    });
    if (result.status >= 400) {
      return null;
    }
    const text = result.body.toString("utf8");
    return robotsParser(robotsUrl, text);
  } catch {
    return null;
  }
}

export function isAllowedByRobots(
  robots: ReturnType<typeof robotsParser> | null,
  url: string,
): boolean {
  if (!robots) {
    return true;
  }
  return robots.isAllowed(url, "website-capture") ?? true;
}