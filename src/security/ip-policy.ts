import ipaddr from "ipaddr.js";

/**
 * Conservative public-unicast policy.
 * Anything ipaddr.js does not classify as global unicast is rejected.
 * IPv4-mapped and transition addresses are accepted only when the embedded
 * IPv4 address is itself public unicast. The local-use NAT64 prefix is always rejected.
 */
export function canonicalizeIp(input: string): string {
  const trimmed = input.trim();
  if (ipaddr.IPv4.isValid(trimmed) || ipaddr.IPv6.isValid(trimmed)) {
    return trimmed;
  }
  try {
    const host = trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
    const hostname = new URL(`http://${host}/`).hostname;
    if (ipaddr.IPv4.isValid(hostname) || ipaddr.IPv6.isValid(hostname)) {
      return hostname;
    }
  } catch {
    // Not a URL-shaped address. The parser below fails closed.
  }
  return trimmed;
}

function ipv4At(bytes: number[], offset: number): string {
  return `${bytes[offset] ?? 0}.${bytes[offset + 1] ?? 0}.${bytes[offset + 2] ?? 0}.${bytes[offset + 3] ?? 0}`;
}

function transitionEmbeddedIpv4(ip: ipaddr.IPv6): string | false | null {
  const range = ip.range();
  const bytes = ip.toByteArray();
  if (range === "ipv4Mapped" || range === "rfc6145") {
    return ipv4At(bytes, 12);
  }
  if (range === "rfc6052") {
    // RFC 8215 local-use prefix 64:ff9b:1::/48 is not a public destination.
    if (ip.parts[2] === 1) {
      return false;
    }
    return ipv4At(bytes, 12);
  }
  if (range === "6to4") {
    return ipv4At(bytes, 2);
  }
  if (range === "teredo") {
    return `${(bytes[12] ?? 0) ^ 0xff}.${(bytes[13] ?? 0) ^ 0xff}.${(bytes[14] ?? 0) ^ 0xff}.${(bytes[15] ?? 0) ^ 0xff}`;
  }
  return null;
}

function isPublic(parsed: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  if (parsed.kind() === "ipv4") {
    return parsed.range() === "unicast";
  }
  const embedded = transitionEmbeddedIpv4(parsed as ipaddr.IPv6);
  if (embedded === false) {
    return false;
  }
  if (embedded) {
    try {
      return isPublic(ipaddr.parse(embedded));
    } catch {
      return false;
    }
  }
  return parsed.range() === "unicast";
}

export function isBlockedIpAddress(ipString: string): boolean {
  if (ipString.includes("%")) {
    return true;
  }
  const canonical = canonicalizeIp(ipString);
  try {
    return !isPublic(ipaddr.parse(canonical));
  } catch {
    return true;
  }
}

export function assertPublicIp(ipString: string, context: string): void {
  if (isBlockedIpAddress(ipString)) {
    throw new Error(`Blocked network destination (${context}): ${ipString}`);
  }
}
