import fs from "node:fs";
import net from "node:net";

export type TcpProbeResult = "connected" | "refused" | "unreachable" | "timeout" | "other";

/**
 * A default route means this process can send packets off its local subnet.
 * The supported capture network is an internal Docker network, which has none.
 * macOS and every other host with a default route fail closed.
 */
export function hasIpv4DefaultRoute(): boolean {
  if (process.platform !== "linux") {
    return true;
  }
  let text: string;
  try {
    text = fs.readFileSync("/proc/net/route", "utf8");
  } catch {
    return true;
  }
  for (const line of text.trim().split("\n").slice(1)) {
    const dest = line.trim().split(/\s+/)[1];
    if (dest === "00000000") {
      return true;
    }
  }
  return false;
}

export function probeTcp(host: string, port: number, timeoutMs: number): Promise<TcpProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: TcpProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const socket = net.connect({ host, port, family: 4 });
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    socket.once("connect", () => finish("connected"));
    socket.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED") finish("refused");
      else if (
        err.code === "ENETUNREACH" ||
        err.code === "EHOSTUNREACH" ||
        err.code === "ENETDOWN" ||
        err.code === "EADDRNOTAVAIL"
      ) {
        finish("unreachable");
      } else finish("other");
    });
  });
}

export async function assertLiveCaptureBoundary(): Promise<void> {
  if (hasIpv4DefaultRoute()) {
    throw new Error(
      "Live capture is disabled. This process has a direct IPv4 route off its local network. " +
        "Run scripts/run-isolated-capture.sh so Node and Chromium share an internal network with no default route. " +
        "Offline XML inventory does not use the network. Environment variables cannot enable live capture.",
    );
  }
  const [publicProbe, metadataProbe] = await Promise.all([
    probeTcp("1.1.1.1", 443, 1000),
    probeTcp("169.254.169.254", 80, 1000),
  ]);
  if (publicProbe !== "unreachable" || metadataProbe !== "unreachable") {
    throw new Error(
      `Live capture is disabled. Direct probes were not unreachable (1.1.1.1=${publicProbe}, metadata=${metadataProbe}).`,
    );
  }
}

export function assertEgressProxy(proxy: string): URL {
  let url: URL;
  try {
    url = new URL(proxy);
  } catch {
    throw new Error(`Invalid egress proxy URL: ${proxy}`);
  }
  if (url.protocol !== "http:") {
    throw new Error("Egress proxy must be an http:// URL");
  }
  if (url.username || url.password) {
    throw new Error("Egress proxy credentials are not allowed");
  }
  if (net.isIP(url.hostname) === 0) {
    throw new Error("Egress proxy host must be an IP literal so capture does not use a second DNS lookup");
  }
  if (!url.port) {
    throw new Error("Egress proxy port is required");
  }
  return url;
}
