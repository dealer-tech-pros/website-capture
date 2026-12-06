import http from "node:http";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { browserLaunchOptions, createCaptureContext } from "../src/capture/playwright.js";
import type { Runtime } from "../src/security/dns.js";
import { assertPublicIp } from "../src/security/ip-policy.js";
import type { BlockedRequest } from "../src/types.js";

function hostPolicyRuntime(): Runtime {
  return {
    directConnect: true,
    assertBoundary() {
      return Promise.resolve();
    },
    assertAddress: assertPublicIp,
    lookup() {
      return Promise.reject(new Error("browser policy test did not expect a hostname lookup"));
    },
  };
}

function listen(onRequest: () => void): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    onRequest();
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<p>sink</p>");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("no port");
      resolve({
        port: addr.port,
        close: () => new Promise((done, reject) => server.close((err) => (err ? reject(err) : done()))),
      });
    });
  });
}

describe("browser network controls", () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch(browserLaunchOptions(null));
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  it("blocks private URLs, websockets, admin paths, form submission, and off-site redirects", async () => {
    const hits = { sink: 0, redirect: 0, socket: 0 };
    const sink = await listen(() => {
      hits.sink += 1;
    });
    const redirectTarget = await listen(() => {
      hits.redirect += 1;
    });
    const socketServer = net.createServer((socket) => {
      hits.socket += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => socketServer.listen(0, "127.0.0.1", resolve));
    const socketAddress = socketServer.address() as net.AddressInfo;
    const originServer = http.createServer((req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${redirectTarget.port}/landed` });
      res.end(req.url ?? "");
    });
    await new Promise<void>((resolve) => originServer.listen(0, "127.0.0.1", resolve));
    const originPort = (originServer.address() as net.AddressInfo).port;

    const blocked: BlockedRequest[] = [];
    const privateContext = await createCaptureContext(
      browser,
      new URL("https://example.test/"),
      [],
      hostPolicyRuntime(),
      blocked,
      null,
    );
    const privatePage = await privateContext.newPage();
    await privatePage.setContent("<p>synthetic</p>");
    const rtc = await privatePage.evaluate("typeof RTCPeerConnection");
    expect(rtc).toBe("undefined");
    const registration = await privatePage.evaluate(`(async () => {
      try {
        await navigator.serviceWorker.register("/sw.js");
        return "registered";
      } catch (error) {
        return "blocked";
      }
    })()`);
    expect(registration).toBe("blocked");
    const sinkUrl = `http://127.0.0.1:${sink.port}/wp-admin`;
    const socketUrl = `ws://127.0.0.1:${socketAddress.port}/`;
    await privatePage.evaluate(`(async () => {
      const url = ${JSON.stringify(sinkUrl)};
      await fetch(url).catch(() => undefined);
      const form = document.createElement("form");
      form.action = url;
      form.method = "post";
      document.body.appendChild(form);
      form.submit();
      try {
        const ws = new WebSocket(${JSON.stringify(socketUrl)});
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 1000);
          ws.addEventListener("error", () => { clearTimeout(timer); resolve(undefined); });
          ws.addEventListener("close", () => { clearTimeout(timer); resolve(undefined); });
          ws.addEventListener("open", () => { clearTimeout(timer); resolve(undefined); });
        });
      } catch (error) {
        void error;
      }
    })()`);
    await Promise.race([
      privatePage
        .evaluate(`(() => { window.location.href = ${JSON.stringify(`http://127.0.0.1:${sink.port}/secret`)}; })()`)
        .catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hits.sink).toBe(0);
    expect(hits.socket).toBe(0);
    expect(blocked.some((entry) => entry.reason.includes("Administrative") || entry.url.includes("wp-admin"))).toBe(
      true,
    );

    const redirectBlocked: BlockedRequest[] = [];
    const redirectRuntime: Runtime = {
      directConnect: true,
      assertBoundary() {
        return Promise.resolve();
      },
      assertAddress(ip, context) {
        if (ip === "127.0.0.1") return;
        assertPublicIp(ip, context);
      },
      lookup(hostname) {
        if (hostname === "fixture.local") return Promise.resolve([{ address: "127.0.0.1" as const, family: 4 as const }]);
        return Promise.reject(new Error(`unexpected lookup ${hostname}`));
      },
    };
    const redirectContext = await createCaptureContext(
      browser,
      new URL(`http://127.0.0.1:${originPort}/`),
      [],
      redirectRuntime,
      redirectBlocked,
      null,
    );
    const redirectPage = await redirectContext.newPage();
    await redirectPage.goto(`http://127.0.0.1:${originPort}/start`, { waitUntil: "commit", timeout: 5000 }).catch(
      () => undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hits.redirect).toBe(0);
    expect(redirectBlocked.some((entry) => entry.url.includes(String(redirectTarget.port)))).toBe(true);

    await privateContext.close();
    await redirectContext.close();
    await new Promise<void>((resolve, reject) => socketServer.close((err) => (err ? reject(err) : resolve())));
    await new Promise<void>((resolve, reject) => originServer.close((err) => (err ? reject(err) : resolve())));
    await sink.close();
    await redirectTarget.close();
  }, 60_000);

  it("keeps the Chromium sandbox enabled in launch options", () => {
    const options = browserLaunchOptions("http://127.0.0.1:8080");
    expect(options.chromiumSandbox).toBe(true);
    expect(options.args?.join(" ")).not.toMatch(/no-sandbox/);
    expect(options.args?.join(" ")).toMatch(/disable-quic/);
    expect(options.args?.join(" ")).toMatch(/WebRTC/);
    expect(options.proxy?.server).toBe("http://127.0.0.1:8080");
  });
});
