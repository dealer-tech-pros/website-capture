import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { imageSize } from "image-size";
import { safeFetch } from "../http/safe-fetch.js";
import {
  assertNotSymlinkTarget,
  safeJoinOutput,
  safeWriteFile,
  sanitizeRemoteFilename,
} from "../security/output-path.js";
import type { AssetRecord } from "../types.js";
import { urlId } from "../url/normalize.js";

const RASTER_TYPES = new Map<string, string>([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["image/gif", ".gif"],
]);

function extensionForContentType(ct: string | null): string | null {
  if (!ct) return null;
  const primary = ct.split(";")[0]?.trim().toLowerCase();
  return RASTER_TYPES.get(primary ?? "") ?? null;
}

function extensionFromUrl(url: URL): string | null {
  const ext = path.extname(url.pathname).toLowerCase();
  if ([".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(ext)) {
    return ext === ".jpeg" ? ".jpg" : ext;
  }
  return null;
}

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
  timeoutMs: number,
  maxBytes: number,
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

  try {
    const parsed = new URL(assetUrl);
    if (parsed.origin !== approvedOrigin.origin) {
      record.errors.push("Third-party asset URL not downloaded");
      return record;
    }

    const result = await safeFetch(assetUrl, {
      timeoutMs,
      maxBytes,
      approvedOrigin,
      context: "asset-download",
    });

    if (result.status >= 400) {
      record.errors.push(`HTTP ${result.status}`);
      return record;
    }

    const ct = result.headers.get("content-type");
    const ext = extensionForContentType(ct) ?? extensionFromUrl(parsed);
    if (!ext) {
      record.errors.push(`Unsupported or unknown raster content-type: ${ct ?? "unknown"}`);
      return record;
    }

    const baseName = sanitizeRemoteFilename(parsed).replace(/\.[^.]+$/, "");
    const filename = `${baseName}-${id.slice(0, 12)}${ext}`;
    const dest = safeJoinOutput(outputRoot, "untrusted-assets", filename);
    await assertNotSymlinkTarget(dest);

    await safeWriteFile(dest, result.body, outputRoot);
    const stat = await fs.stat(dest);
    if (stat.size > maxBytes) {
      await fs.unlink(dest);
      record.errors.push("Asset exceeded size limit after write");
      return record;
    }

    const hash = crypto.createHash("sha256").update(result.body).digest("hex");
    let width: number | null = null;
    let height: number | null = null;
    try {
      const dims = imageSize(result.body);
      width = dims.width ?? null;
      height = dims.height ?? null;
    } catch {
      record.errors.push("Could not read image dimensions");
    }

    record.localFilename = path.join("untrusted-assets", filename);
    record.detectedType = ct?.split(";")[0] ?? null;
    record.fileSize = stat.size;
    record.width = width;
    record.height = height;
    record.sha256 = hash;
    record.downloaded = true;
    return record;
  } catch (err: unknown) {
    record.errors.push(err instanceof Error ? err.message : String(err));
    return record;
  }
}