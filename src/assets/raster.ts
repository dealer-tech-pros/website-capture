import { imageSize } from "image-size";
import { MAX_IMAGE_EDGE, MAX_IMAGE_PIXELS } from "../limits.js";

export type RasterType = "png" | "jpeg" | "gif" | "webp";

export interface ValidRaster {
  type: RasterType;
  width: number;
  height: number;
}

function magicType(buf: Buffer): RasterType | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "jpeg";
  }
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString("ascii");
    if (head === "GIF87a" || head === "GIF89a") return "gif";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function normalizedDetected(type: string | undefined): RasterType | null {
  if (type === "png" || type === "gif" || type === "webp") return type;
  if (type === "jpg" || type === "jpeg") return "jpeg";
  return null;
}

export function extensionForRaster(type: RasterType): string {
  if (type === "jpeg") return ".jpg";
  if (type === "png") return ".png";
  if (type === "gif") return ".gif";
  return ".webp";
}

/**
 * Accept only a supported raster whose magic bytes and parsed structure agree.
 * URL extensions and Content-Type are not consulted. Bytes are not sanitized.
 */
export function validateRasterBytes(bytes: Buffer): ValidRaster {
  const magic = magicType(bytes);
  if (!magic) {
    throw new Error("Unsupported or invalid raster bytes");
  }
  let detected: ReturnType<typeof imageSize>;
  try {
    detected = imageSize(bytes);
  } catch {
    throw new Error("Invalid image structure");
  }
  const detectedType = normalizedDetected(detected.type);
  if (!detectedType || detectedType !== magic) {
    throw new Error("Image structure does not match the raster signature");
  }
  const width = detected.width ?? 0;
  const height = detected.height ?? 0;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error("Invalid image dimensions");
  }
  if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE || width * height > MAX_IMAGE_PIXELS) {
    throw new Error(`Image dimensions exceed limit (${MAX_IMAGE_EDGE}px edge, ${MAX_IMAGE_PIXELS} pixels)`);
  }
  return { type: magic, width, height };
}
