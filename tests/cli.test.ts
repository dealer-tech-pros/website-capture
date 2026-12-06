import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseViewports } from "../src/run-capture.js";

const root = path.join(import.meta.dirname, "..");
const cli = path.join(root, "dist", "cli.js");

describe("CLI", () => {
  it("prints version", () => {
    const result = spawnSync(process.execPath, [cli, "--version"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("0.1.0");
  });

  it("requires output directory", () => {
    const result = spawnSync(process.execPath, [cli, "https://example.test/", "--inventory-only"], {
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/required option|output/i);
  });

  it("rejects invalid viewport", () => {
    expect(() => parseViewports("desktop,watch")).toThrow(/Unknown viewport/);
  });

  it("does not let environment variables enable a localhost capture", async () => {
    const hits = { n: 0 };
    const server = http.createServer((_req, res) => {
      hits.n += 1;
      res.end("no");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "wc-cli-"));
    const result = spawnSync(
      process.execPath,
      [cli, `http://127.0.0.1:${addr.port}/`, "--output", outputDir, "--inventory-only"],
      {
        encoding: "utf8",
        timeout: 20_000,
        env: {
          ...process.env,
          WEBSITE_CAPTURE_FIXTURE_MODE: "1",
          WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER: "1",
          WEBSITE_CAPTURE_ISOLATED: "1",
          VITEST: "true",
        },
      },
    );
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}\n${result.stdout}`).toMatch(/Live capture is disabled/);
    expect(hits.n).toBe(0);
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });
});

describe("distributed build", () => {
  it("does not contain production bypass switches", async () => {
    const names = [
      "WEBSITE_CAPTURE_FIXTURE_MODE",
      "WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER",
      "WEBSITE_CAPTURE_ISOLATED",
    ];
    const files = await fs.readdir(path.join(root, "dist"), { recursive: true });
    const js = files.filter((file) => String(file).endsWith(".js"));
    expect(js.length).toBeGreaterThan(0);
    for (const file of js) {
      const text = await fs.readFile(path.join(root, "dist", String(file)), "utf8");
      for (const name of names) {
        expect(text, String(file)).not.toContain(name);
      }
    }
  });
});
