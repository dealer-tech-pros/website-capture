import fs from "node:fs/promises";
import path from "node:path";

export async function resolveSafeOutputDir(
  outputDir: string,
  repoRoot: string,
): Promise<string> {
  const resolved = path.resolve(outputDir);
  const repoResolved = path.resolve(repoRoot);

  if (resolved === repoResolved || resolved.startsWith(repoResolved + path.sep)) {
    throw new Error(
      "Output directory must not be inside the source repository. Choose a path outside the project.",
    );
  }

  await fs.mkdir(resolved, { recursive: true });

  const stat = await fs.lstat(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Output path is not a directory: ${resolved}`);
  }

  return resolved;
}

export function safeJoinOutput(base: string, ...segments: string[]): string {
  const joined = path.resolve(base, ...segments);
  const baseResolved = path.resolve(base);
  if (joined !== baseResolved && !joined.startsWith(baseResolved + path.sep)) {
    throw new Error("Output path traversal blocked");
  }
  return joined;
}

export async function safeWriteFile(
  filePath: string,
  data: string | Buffer,
  outputRoot: string,
): Promise<void> {
  const resolved = path.resolve(filePath);
  const root = path.resolve(outputRoot);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error("Refusing to write outside output directory");
  }

  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });

  const parent = await fs.lstat(dir);
  if (!parent.isDirectory()) {
    throw new Error("Invalid output parent path");
  }

  await fs.writeFile(resolved, data, { encoding: typeof data === "string" ? "utf8" : undefined });
}

export async function assertNotSymlinkTarget(filePath: string): Promise<void> {
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink()) {
      throw new Error(`Symlink write blocked: ${filePath}`);
    }
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

export function sanitizeRemoteFilename(url: URL): string {
  const base = path.basename(url.pathname) || "asset";
  const cleaned = base.replace(/[^\w.-]+/g, "_").slice(0, 120);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "asset.bin";
  }
  return cleaned;
}