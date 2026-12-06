import dns from "node:dns/promises";
import net from "node:net";
import { assertPublicIp, canonicalizeIp } from "./ip-policy.js";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type HostnameLookup = (hostname: string) => Promise<ResolvedAddress[]>;

export interface Runtime {
  lookup: HostnameLookup;
  assertAddress: (ip: string, context: string) => void;
  assertBoundary: () => Promise<void>;
  /**
   * Fixture tests connect directly with a pinned lookup.
   * Production runtime keeps this false and uses the egress proxy.
   */
  directConnect: boolean;
}

export async function productionLookup(hostname: string): Promise<ResolvedAddress[]> {
  const canonical = canonicalizeIp(hostname);
  const family = net.isIP(canonical);
  if (family === 4 || family === 6) {
    return [{ address: canonical, family }];
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0) {
    return [];
  }
  return records.map((rec) => ({
    address: rec.address,
    family: rec.family === 6 ? 6 : 4,
  }));
}

/**
 * Resolve once and return the address the socket must use.
 * Every returned address has to pass the destination policy.
 * Callers must not perform a second lookup.
 */
export async function resolvePinnedAddress(
  hostname: string,
  context: string,
  runtime: Runtime,
): Promise<ResolvedAddress> {
  const canonical = canonicalizeIp(hostname);
  const literalFamily = net.isIP(canonical);
  const records: ResolvedAddress[] =
    literalFamily === 4
      ? [{ address: canonical, family: 4 }]
      : literalFamily === 6
        ? [{ address: canonical, family: 6 }]
        : await runtime.lookup(hostname);
  if (records.length === 0) {
    throw new Error(`DNS resolution failed (${context}): ${hostname}`);
  }
  for (const rec of records) {
    runtime.assertAddress(rec.address, `${context} → ${hostname}`);
  }
  const pinned = records[0];
  if (!pinned) {
    throw new Error(`DNS resolution failed (${context}): ${hostname}`);
  }
  return pinned;
}

export const productionRuntime: Runtime = {
  lookup: productionLookup,
  assertAddress: assertPublicIp,
  assertBoundary: async () => {
    const { assertLiveCaptureBoundary } = await import("./isolation.js");
    await assertLiveCaptureBoundary();
  },
  directConnect: false,
};
