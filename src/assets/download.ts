import crypto from "node:crypto";
import path from "node:path";
import { safeFetch, type SafeFetchOptions } from "../http/safe-fetch.js";
import { safeJoinOutput, safeWriteFile, sanitizeRemoteFilename } from "../security/output-path.js";
import { isApprovedAssetUrl } from "../security/url-policy.js";
import type { AssetRecord } from "../types.js";
import { urlId } from "../url/normalize.js";
import { extensionForRaster, validateRasterBytes } from "./raster.js";

export function classifyAssetUrl(assetUrl: string): "raster" | "svg" | "font" | "other" {
  try {
    const u = new URL(assetUrl);
    const ext = path.extname(u.pathname).toLowerCase();
    if (ext === ".svg") return "svg";
    if ([".woff", ".woff2", ".ttf", ".otf", ".eot"].includes(ext)) return "font";
    if ([".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(ext)) return "raster";
    return "other";
  } catch {
    return "other";
  }
}

export async function downloadRasterAsset(
  assetUrl: string,
  outputRoot: string,
  approvedOrigin: URL,
  pageUrl: string,
  fetchOptions: Omit<SafeFetchOptions, "approvedOrigin" | "context">,
  allowAssetOrigins: readonly string[],
): Promise<AssetRecord> {
  const id = urlId(assetUrl);
  const record: AssetRecord = {
    id,
    originalUrl: assetUrl,
    localFilename: null,
    detectedType: null,
    fileSize: null,
    width: null,
    height: null,
    sha256: null,
    referencingPages: [pageUrl],
    downloaded: false,
    errors: [],
  };

  const classification = classifyAssetUrl(assetUrl);
  if (classification !== "raster") {
    record.errors.push(`Asset type not downloaded in v0.1.0: ${classification}`);
    return record;
  }

  let parsed: URL;
  try {
    parsed = new URL(assetUrl);
  } catch {
    record.errors.push("Invalid asset URL");
    return record;
  }
  if (!isApprovedAssetUrl(parsed, approvedOrigin, allowAssetOrigins)) {
    record.errors.push("Third-party asset URL not downloaded");
    return record;
  }

  try {
    const result = await safeFetch(assetUrl, {
      ...fetchOptions,
      approvedOrigin,
      context: "asset-download",
    });
    if (result.status >= 400) {
      record.errors.push(`HTTP ${result.status}`);
      return record;
    }

    const image = validateRasterBytes(result.body);
    const baseName = sanitizeRemoteFilename(parsed).replace(/\.[^.]+$/, "");
    const filename = `${baseName}-${id.slice(0, 12)}${extensionForRaster(image.type)}`;
    const dest = safeJoinOutput(outputRoot, "untrusted-assets", filename);
    await safeWriteFile(dest, result.body, outputRoot);

    record.localFilename = path.join("untrusted-assets", filename);
    record.detectedType = image.type === "jpeg" ? "image/jpeg" : `image/${image.type}`;
    record.fileSize = result.body.length;
    record.width = image.width;
    record.height = image.height;
    record.sha256 = crypto.createHash("sha256").update(result.body).digest("hex");
    record.downloaded = true;
    return record;
  } catch (err: unknown) {
    record.errors.push(err instanceof Error ? err.message : String(err));
    record.downloaded = false;
    return record;
  }
}
