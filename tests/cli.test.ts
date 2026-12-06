import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";

const cli = path.join(import.meta.dirname, "..", "dist", "cli.js");

describe("CLI", () => {
  it("prints version", () => {
    const result = spawnSync(process.execPath, [cli, "--version"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("0.1.0");
  });

  it("requires output directory", () => {
    const result = spawnSync(
      process.execPath,
      [cli, "https://example.test/", "--inventory-only"],
      { encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/required option|output/i);
  });

  it("rejects invalid viewport", async () => {
    const { parseViewports } = await import("../src/run-capture.js");
    expect(() => parseViewports("desktop,watch")).toThrow(/Unknown viewport/);
  });
});