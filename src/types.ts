export type ViewportPreset = "desktop" | "tablet" | "mobile";

export type DiscoverySource =
  | "seed"
  | "navigation"
  | "hyperlink"
  | "sitemap"
  | "wordpress-export"
  | "allowlist";

export type CaptureStatus =
  | "pending"
  | "inventoried"
  | "captured"
  | "failed"
  | "skipped";

export interface RedirectHop {
  url: string;
  status: number;
}

export interface PageRecord {
  id: string;
  originalUrl: string;
  finalUrl: string;
  normalizedUrl: string;
  title: string;
  httpStatus: number | null;
  redirectChain: RedirectHop[];
  parentUrl: string | null;
  inNavigation: boolean;
  discoverySource: DiscoverySource;
  captureStatus: CaptureStatus;
  errors: string[];
  reviewCandidate: boolean;
  reviewReasons: string[];
}

export interface SeoRecord {
  pageId: string;
  url: string;
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  openGraph: Record<string, string>;
  structuredData: string[];
  headings: { level: number; text: string }[];
  robots: string | null;
  sitemapRefs: string[];
  imageAlts: { src: string; alt: string }[];
  forms: {
    action: string;
    method: string;
    fields: { name: string; type: string; label: string }[];
  }[];
  fontReferences: string[];
  externalServiceRefs: string[];
}

export interface AssetRecord {
  id: string;
  originalUrl: string;
  localFilename: string | null;
  detectedType: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
  sha256: string | null;
  referencingPages: string[];
  downloaded: boolean;
  errors: string[];
}

export interface BlockedRequest {
  url: string;
  method: string;
  reason: string;
  phase: "discovery" | "browser";
}

export interface CaptureFailure {
  pageId: string;
  url: string;
  viewport: ViewportPreset | null;
  phase: string;
  message: string;
}

export interface WordPressPage {
  wpId: string;
  title: string;
  slug: string;
  permalink: string;
  parentId: string | null;
  status: string;
  content: string;
  mediaRefs: { id: string; url: string }[];
  reviewCandidate: boolean;
  reviewReasons: string[];
}

export interface ViewportConfig {
  name: ViewportPreset;
  width: number;
  height: number;
}

export const VIEWPORTS: Record<ViewportPreset, ViewportConfig> = {
  desktop: { name: "desktop", width: 1440, height: 900 },
  tablet: { name: "tablet", width: 768, height: 1024 },
  mobile: { name: "mobile", width: 390, height: 844 },
};

export interface CaptureOptions {
  targetUrl: string;
  outputDir: string;
  inventoryOnly: boolean;
  wordpressExport: string | null;
  allowPages: string[] | null;
  pageLimit: number;
  maxDepth: number;
  timeoutMs: number;
  requestIntervalMs: number;
  viewports: ViewportPreset[];
  maxResponseBytes: number;
  maxAssetBytes: number;
  maxConcurrent: number;
  repoRoot: string;
  egressProxy?: string | null;
  allowAssetOrigins?: string[];
  maxRequests?: number;
  offlineXml?: boolean;
}