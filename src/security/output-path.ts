import fs from "node:fs/promises";
import path from "node:path";

function isEnoent(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && "code" in err && err.code === "ENOENT");
}

function comparable(input: string): string {
  const resolved = path.resolve(input);
  if (resolved === "/private/tmp" || resolved.startsWith("/private/tmp/")) {
    return `/tmp${resolved.slice("/private/tmp".length)}`;
  }
  if (resolved === "/private/var" || resolved.startsWith("/private/var/")) {
    return `/var${resolved.slice("/private/var".length)}`;
  }
  return resolved;
}

async function canonicalDestination(target: string): Promise<string> {
  let current = path.resolve(target);
  const missing: string[] = [];
  while (true) {
    try {
      await fs.lstat(current);
      break;
    } catch (err: unknown) {
      if (!isEnoent(err)) throw err;
      const parent = path.dirname(current);
      if (parent === current) throw err;
      missing.push(path.basename(current));
      current = parent;
    }
  }
  const realBase = await fs.realpath(current);
  return path.resolve(realBase, ...missing.reverse());
}

async function assertNotInsideGitWorkTree(dir: string): Promise<void> {
  let current = dir;
  while (true) {
    try {
      await fs.lstat(path.join(current, ".git"));
      throw new Error(
        "Output directory must not be inside a Git working tree. Choose a directory that is not part of a repository.",
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith("Output directory must not")) {
        throw err;
      }
      if (!isEnoent(err)) throw err;
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

async function assertNotInsideRepo(canonical: string, repoRoot: string): Promise<void> {
  let repoReal: string;
  try {
    repoReal = await fs.realpath(repoRoot);
  } catch (err: unknown) {
    if (!isEnoent(err)) throw err;
    repoReal = path.resolve(repoRoot);
  }
  const candidate = comparable(canonical);
  const repo = comparable(repoReal);
  if (candidate === repo || candidate.startsWith(repo + path.sep)) {
    throw new Error(
      "Output directory must not be inside the source repository. Choose a path outside the project.",
    );
  }
}

export async function resolveSafeOutputDir(outputDir: string, repoRoot: string): Promise<string> {
  const logical = path.resolve(outputDir);
  const canonical = await canonicalDestination(logical);
  if (comparable(canonical) !== comparable(logical)) {
    throw new Error(`Unsafe symlink in output path: ${logical}`);
  }
  await assertNotInsideGitWorkTree(canonical);
  await assertNotInsideRepo(canonical, repoRoot);

  await fs.mkdir(logical, { recursive: true });
  const created = await fs.realpath(logical);
  const createdStat = await fs.lstat(logical);
  if (createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
    throw new Error(`Output path is not a real directory: ${logical}`);
  }
  if (comparable(created) !== comparable(logical)) {
    throw new Error(`Unsafe symlink in output path: ${logical}`);
  }
  await assertNotInsideGitWorkTree(created);
  await assertNotInsideRepo(created, repoRoot);
  return logical;
}

export function safeJoinOutput(base: string, ...segments: string[]): string {
  const joined = path.resolve(base, ...segments);
  const baseResolved = path.resolve(base);
  const relative = path.relative(baseResolved, joined);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Output path traversal blocked");
  }
  return joined;
}

async function assertNoSymlinkComponents(root: string, target: string): Promise<void> {
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Refusing to write outside output directory");
  }
  const parts = relative.split(path.sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink output path blocked: ${current}`);
      }
    } catch (err: unknown) {
      if (isEnoent(err)) return;
      throw err;
    }
  }
}

export async function safeMkdir(dir: string, outputRoot: string): Promise<void> {
  const resolved = path.resolve(dir);
  const root = path.resolve(outputRoot);
  await assertNoSymlinkComponents(root, resolved);
  const relative = path.relative(root, resolved);
  const parts = relative.split(path.sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    let stat: Awaited<ReturnType<typeof fs.lstat>> | null = null;
    try {
      stat = await fs.lstat(current);
    } catch (err: unknown) {
      if (!isEnoent(err)) throw err;
    }
    if (!stat) {
      await fs.mkdir(current);
      continue;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlink output path blocked: ${current}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Output path is not a directory: ${current}`);
    }
  }
}

export async function safeWriteFile(
  filePath: string,
  data: string | Buffer,
  outputRoot: string,
): Promise<void> {
  const resolved = path.resolve(filePath);
  const root = path.resolve(outputRoot);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Refusing to write outside output directory");
  }
  await safeMkdir(path.dirname(resolved), root);
  try {
    const stat = await fs.lstat(resolved);
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlink write blocked: ${resolved}`);
    }
    throw new Error(`Refusing to overwrite existing output file: ${resolved}`);
  } catch (err: unknown) {
    if (!isEnoent(err)) throw err;
  }
  const handle = await fs.open(resolved, "wx");
  try {
    await handle.writeFile(data);
  } catch (err: unknown) {
    await handle.close();
    await fs.unlink(resolved).catch(() => undefined);
    throw err;
  }
  await handle.close();
}

export function sanitizeRemoteFilename(url: URL): string {
  const base = path.basename(url.pathname) || "asset";
  const cleaned = base.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "asset.bin";
  }
  return cleaned;
}
