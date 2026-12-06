import ipaddr from "ipaddr.js";

const BLOCKED_RANGES = new Set([
  "loopback",
  "private",
  "linkLocal",
  "uniqueLocal",
  "reserved",
  "broadcast",
]);

const CLOUD_METADATA_IPV4 = "169.254.169.254";

export function isBlockedIpAddress(ipString: string): boolean {
  let ip: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    ip = ipaddr.parse(ipString);
  } catch {
    return true;
  }

  if (ip.kind() === "ipv4" && ip.toString() === CLOUD_METADATA_IPV4) {
    return true;
  }

  const range = ip.range();
  if (BLOCKED_RANGES.has(range)) {
    return true;
  }

  // Documentation and shared address space
  if (ip.kind() === "ipv4") {
    const octets = (ip as ipaddr.IPv4).octets;
    if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) {
      return true;
    }
  }

  return false;
}

export function assertPublicIp(ipString: string, context: string): void {
  if (isBlockedIpAddress(ipString)) {
    throw new Error(`Blocked network destination (${context}): ${ipString}`);
  }
}