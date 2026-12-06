import fs from "node:fs/promises";
import { safeJoinOutput, safeWriteFile } from "../security/output-path.js";
import type { AssetRecord, PageRecord, SeoRecord } from "../types.js";

export async function ensureOutputLayout(outputDir: string): Promise<void> {
  const dirs = [
    "screenshots/desktop",
    "screenshots/tablet",
    "screenshots/mobile",
    "rendered-pages",
    "untrusted-assets",
    "inventory",
  ];
  for (const d of dirs) {
    await fs.mkdir(safeJoinOutput(outputDir, d), { recursive: true });
  }
}

export async function writeInventoryJson(
  outputDir: string,
  pages: PageRecord[],
  assets: AssetRecord[],
  redirects: unknown[],
  seo: SeoRecord[],
): Promise<void> {
  await safeWriteFile(
    safeJoinOutput(outputDir, "inventory", "pages.json"),
    JSON.stringify(pages, null, 2),
    outputDir,
  );
  await safeWriteFile(
    safeJoinOutput(outputDir, "inventory", "assets.json"),
    JSON.stringify(assets, null, 2),
    outputDir,
  );
  await safeWriteFile(
    safeJoinOutput(outputDir, "inventory", "redirects.json"),
    JSON.stringify(redirects, null, 2),
    outputDir,
  );
  await safeWriteFile(
    safeJoinOutput(outputDir, "inventory", "seo.json"),
    JSON.stringify(seo, null, 2),
    outputDir,
  );
}