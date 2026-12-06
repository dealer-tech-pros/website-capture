import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.join(import.meta.dirname, "..");

async function read(relative: string): Promise<string> {
  return fs.readFile(path.join(root, relative), "utf8");
}

describe("isolation prerequisites", () => {
  it("does not treat an environment variable or container marker as isolation", async () => {
    const sourceFiles = ["src/security/dns.ts", "src/security/isolation.ts", "src/capture/playwright.ts", "src/cli.ts"];
    for (const file of sourceFiles) {
      const text = await read(file);
      expect(text, file).not.toContain("WEBSITE_CAPTURE_ISOLATED");
      expect(text, file).not.toContain("WEBSITE_CAPTURE_FIXTURE_MODE");
      expect(text, file).not.toContain("WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER");
      expect(text, file).not.toContain("/.dockerenv");
    }
    const script = await read("scripts/run-isolated-capture.sh");
    expect(script).not.toContain("WEBSITE_CAPTURE_ISOLATED");
    expect(script).not.toContain("--ipc=host");
    expect(script).not.toContain("npm ci");
    expect(script).not.toContain("--network=host");
    expect(script).not.toContain("--privileged");
    expect(script).toContain("--cap-drop=ALL");
    expect(script).toContain("--read-only");
    expect(script).toContain("--shm-size");
    expect(script).toContain("--internal");
    const docker = await read("Dockerfile");
    const pkg = JSON.parse(await read("package.json")) as { dependencies: { playwright: string } };
    expect(docker).toContain(`mcr.microsoft.com/playwright:v${pkg.dependencies.playwright}-jammy`);
    const workflow = await read(".github/workflows/ci.yml");
    expect(workflow).toMatch(/permissions:\s*\n\s*contents:\s*read/);
  });
});
