import dns from "node:dns/promises";
import { assertPublicIp } from "./ip-policy.js";

function fixtureModeAllows(hostname: string): boolean {
  return (
    process.env.VITEST === "true" &&
    process.env.WEBSITE_CAPTURE_FIXTURE_MODE === "1" &&
    (hostname === "127.0.0.1" || hostname === "localhost")
  );
}

export async function resolveAndValidateHostname(
  hostname: string,
  context: string,
): Promise<void> {
  if (fixtureModeAllows(hostname)) {
    return;
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new Error(`DNS resolution failed (${context}): ${hostname}`);
  }
  for (const rec of records) {
    assertPublicIp(rec.address, `${context} → ${hostname}`);
  }
}