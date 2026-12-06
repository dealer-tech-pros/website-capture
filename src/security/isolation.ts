import fs from "node:fs";

export type IsolationMode = "docker" | "test-override" | "none";

export interface IsolationStatus {
  ok: boolean;
  mode: IsolationMode;
  message: string;
}

/**
 * Live browser capture against potentially compromised sites requires isolation
 * beyond a normal Playwright browser context (disposable container/VM, restricted
 * network, no host credentials). See README for Docker setup.
 */
export function checkBrowserIsolation(): IsolationStatus {
  if (process.env.WEBSITE_CAPTURE_ISOLATED === "1") {
    return {
      ok: true,
      mode: "docker",
      message: "Isolation confirmed via WEBSITE_CAPTURE_ISOLATED=1",
    };
  }

  if (fs.existsSync("/.dockerenv")) {
    return {
      ok: true,
      mode: "docker",
      message: "Running inside a Docker container (/.dockerenv present)",
    };
  }

  if (process.env.WEBSITE_CAPTURE_TEST_UNSAFE_BROWSER === "1") {
    return {
      ok: true,
      mode: "test-override",
      message: "Test-only unsafe browser override (not for production capture)",
    };
  }

  return {
    ok: false,
    mode: "none",
    message:
      "Browser isolation not established. Run capture inside an isolated Docker environment " +
      "and set WEBSITE_CAPTURE_ISOLATED=1, or follow README isolation instructions. " +
      "Inventory-only mode does not require browser isolation.",
  };
}

export function requireBrowserIsolation(): void {
  const status = checkBrowserIsolation();
  if (!status.ok) {
    throw new Error(status.message);
  }
}