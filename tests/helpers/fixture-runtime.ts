import type { Runtime } from "../../src/security/dns.js";
import { assertPublicIp } from "../../src/security/ip-policy.js";

/** Test-only direct connections to the loopback fixture. Not used by the CLI. */
export function fixtureRuntime(): Runtime {
  return {
    directConnect: true,
    assertBoundary() {
      return Promise.resolve();
    },
    assertAddress(ip: string, context: string) {
      if (ip === "127.0.0.1") return;
      assertPublicIp(ip, context);
    },
    lookup(hostname: string) {
      if (hostname === "localhost" || hostname === "127.0.0.1") {
        return Promise.resolve([{ address: "127.0.0.1" as const, family: 4 as const }]);
      }
      return Promise.reject(new Error(`Unexpected fixture lookup: ${hostname}`));
    },
  };
}
