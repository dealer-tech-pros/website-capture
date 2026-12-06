import { safeJoinOutput, safeMkdir, safeWriteFile } from "../security/output-path.js";
import type { AssetRecord, BlockedRequest, PageRecord, SeoRecord } from "../types.js";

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
    await safeMkdir(safeJoinOutput(outputDir, d), outputDir);
  }
}

export async function writeInventoryJson(
  outputDir: string,
  pages: PageRecord[],
  assets: AssetRecord[],
  redirects: unknown[],
  seo: SeoRecord[],
  blocked: BlockedRequest[],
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
  await safeWriteFile(
    safeJoinOutput(outputDir, "inventory", "blocked-requests.json"),
    JSON.stringify(blocked, null, 2),
    outputDir,
  );
}