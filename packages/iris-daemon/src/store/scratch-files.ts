import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";

const MAX_WALK_DEPTH = 5;
const MAX_SCRATCH_FILES = 200;
const MAX_READ_BYTES = 128 * 1024;
const BINARY_SNIFF_BYTES = 8192;

const SKIP_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
]);

const BINARY_EXTENSIONS = new Set(
  [
    ".png,.jpg,.jpeg,.webp,.gif,.bmp,.ico,.avif,.heic,.heif,.tiff,.tif",
    ".pdf,.zip,.gz,.tgz,.tar,.bz2,.xz,.7z,.rar,.zst",
    ".mp4,.m4v,.mov,.webm,.avi,.mkv,.mp3,.wav,.ogg,.m4a,.flac,.aac,.opus",
    ".woff,.woff2,.ttf,.otf,.eot,.sqlite,.sqlite3,.db,.parquet,.arrow,.feather",
    ".npy,.npz,.pkl,.pickle,.bin,.exe,.dll,.so,.dylib,.wasm,.o,.a",
    ".class,.pyc,.pyo,.jar,.dmg,.iso,.docx,.xlsx,.pptx",
  ]
    .join(",")
    .split(","),
);

type FileStats = {
  readonly size: number;
  readonly mtime: Date;
  readonly isFile: () => boolean;
  readonly isDirectory: () => boolean;
};
type ScratchDirent = {
  readonly name: string;
  readonly isSymbolicLink: () => boolean;
  readonly isDirectory: () => boolean;
  readonly isFile: () => boolean;
};

export type ScratchFileEntry = {
  readonly relativePath: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly updatedAt: string;
  readonly isBinary: boolean;
};

export type ScratchFileContent = {
  readonly relativePath: string;
  readonly content: string;
  readonly sizeBytes: number;
  readonly updatedAt: string;
  readonly truncated: boolean;
  readonly isBinary: boolean;
};

export class ScratchPathError extends Error {
  constructor(message = "Path outside scratch directory") {
    super(message);
    this.name = "ScratchPathError";
  }
}

export class ScratchNotFoundError extends Error {
  constructor(message = "Scratch file not found") {
    super(message);
    this.name = "ScratchNotFoundError";
  }
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const prefix = rootReal.endsWith(path.sep)
    ? rootReal
    : `${rootReal}${path.sep}`;
  return candidateReal.startsWith(prefix);
}

function isBinaryExtension(filePath: string): boolean {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function hasNulByte(bytes: Uint8Array): boolean {
  return bytes.includes(0);
}

async function detectIsBinary(
  filePath: string,
  sizeBytes: number,
): Promise<boolean> {
  if (isBinaryExtension(filePath)) return true;
  if (sizeBytes === 0) return false;
  const head = await Bun.file(filePath)
    .slice(0, Math.min(sizeBytes, BINARY_SNIFF_BYTES))
    .bytes();
  return hasNulByte(head);
}

export function validateRelativePath(rawRelativePath: string): string {
  if (
    rawRelativePath === "" ||
    rawRelativePath.includes("\0") ||
    rawRelativePath.includes("\\") ||
    path.isAbsolute(rawRelativePath) ||
    path.posix.isAbsolute(rawRelativePath)
  ) {
    throw new ScratchPathError("Path outside scratch directory");
  }
  if (rawRelativePath.split("/").includes("..")) {
    throw new ScratchPathError("Path outside scratch directory");
  }
  const normalized = path.posix.normalize(rawRelativePath);
  if (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    throw new ScratchPathError("Path outside scratch directory");
  }
  return normalized;
}

async function checkEscapingMissingCandidate(
  rootReal: string,
  candidate: string,
): Promise<void> {
  const linkInfo = await lstat(candidate).catch(() => null);
  if (linkInfo?.isSymbolicLink() === true) {
    const linkTarget = await readlink(candidate).catch(() => null);
    if (linkTarget !== null) {
      const resolvedLink = path.resolve(path.dirname(candidate), linkTarget);
      if (!isInsideRoot(rootReal, resolvedLink)) {
        throw new ScratchPathError("Path outside scratch directory");
      }
    }
  }
  const parentReal = await realpath(path.dirname(candidate)).catch(() => null);
  if (
    parentReal !== null &&
    parentReal !== rootReal &&
    !isInsideRoot(rootReal, parentReal)
  ) {
    throw new ScratchPathError("Path outside scratch directory");
  }
}

export async function resolveScratchFilePath(
  scratchDir: string,
  rawRelativePath: string,
): Promise<{
  readonly normalizedRel: string;
  readonly targetReal: string;
  readonly info: FileStats;
}> {
  const normalizedRel = validateRelativePath(rawRelativePath);
  let rootReal: string;
  try {
    rootReal = await realpath(scratchDir);
  } catch {
    throw new ScratchNotFoundError("Scratch file not found");
  }

  const candidate = path.resolve(rootReal, normalizedRel);
  if (!isInsideRoot(rootReal, candidate)) {
    throw new ScratchPathError("Path outside scratch directory");
  }

  let targetReal: string;
  try {
    targetReal = await realpath(candidate);
  } catch {
    await checkEscapingMissingCandidate(rootReal, candidate);
    throw new ScratchNotFoundError("Scratch file not found");
  }

  if (!isInsideRoot(rootReal, targetReal)) {
    throw new ScratchPathError("Path outside scratch directory");
  }

  const info = await stat(targetReal);
  if (!info.isFile()) {
    throw new ScratchPathError("Path is not a file");
  }
  return { normalizedRel, targetReal, info };
}

type WalkContext = {
  readonly rootReal: string;
  readonly visitedDirs: Set<string>;
  readonly entries: ScratchFileEntry[];
};

type DirentTarget = {
  readonly dirent: ScratchDirent;
  readonly absPath: string;
  readonly relPath: string;
  readonly depth: number;
};

async function recordFileEntry(
  ctx: WalkContext,
  entry: {
    readonly filePath: string;
    readonly relPath: string;
    readonly name: string;
    readonly info: FileStats;
  },
): Promise<void> {
  if (ctx.entries.length >= MAX_SCRATCH_FILES) return;
  const isBinary = await detectIsBinary(entry.filePath, entry.info.size);
  ctx.entries.push({
    relativePath: entry.relPath,
    name: entry.name,
    sizeBytes: entry.info.size,
    updatedAt: entry.info.mtime.toISOString(),
    isBinary,
  });
}

async function recurseIntoSubdir(
  ctx: WalkContext,
  realSub: string,
  relPath: string,
  depth: number,
): Promise<void> {
  if (depth >= MAX_WALK_DEPTH || ctx.visitedDirs.has(realSub)) return;
  ctx.visitedDirs.add(realSub);
  await walkScratchDir(ctx, realSub, relPath, depth + 1);
}

async function processSymlinkDirent(
  ctx: WalkContext,
  target: DirentTarget,
): Promise<void> {
  const realTarget = await realpath(target.absPath).catch(() => null);
  if (realTarget === null || !isInsideRoot(ctx.rootReal, realTarget)) return;
  const info = await stat(realTarget).catch(() => null);
  if (info === null) return;
  if (info.isDirectory()) {
    await recurseIntoSubdir(ctx, realTarget, target.relPath, target.depth);
    return;
  }
  if (info.isFile()) {
    await recordFileEntry(ctx, {
      filePath: realTarget,
      relPath: target.relPath,
      name: target.dirent.name,
      info,
    });
  }
}

async function processScratchDirent(
  ctx: WalkContext,
  target: DirentTarget,
): Promise<void> {
  if (SKIP_DIR_NAMES.has(target.dirent.name)) return;
  if (target.dirent.isSymbolicLink()) {
    await processSymlinkDirent(ctx, target);
    return;
  }
  if (target.dirent.isDirectory()) {
    const realSub = await realpath(target.absPath).catch(() => null);
    if (realSub === null || !isInsideRoot(ctx.rootReal, realSub)) return;
    await recurseIntoSubdir(ctx, realSub, target.relPath, target.depth);
    return;
  }
  if (target.dirent.isFile()) {
    const info = await stat(target.absPath).catch(() => null);
    if (info === null || !info.isFile()) return;
    await recordFileEntry(ctx, {
      filePath: target.absPath,
      relPath: target.relPath,
      name: target.dirent.name,
      info,
    });
  }
}

async function walkScratchDir(
  ctx: WalkContext,
  currentDir: string,
  relPrefix: string,
  depth: number,
): Promise<void> {
  if (ctx.entries.length >= MAX_SCRATCH_FILES) return;
  const dirents = await readdir(currentDir, { withFileTypes: true }).catch(
    () => [],
  );
  dirents.sort((a, b) => a.name.localeCompare(b.name));

  for (const dirent of dirents) {
    if (ctx.entries.length >= MAX_SCRATCH_FILES) break;
    const absPath = path.join(currentDir, dirent.name);
    const relPath =
      relPrefix === "" ? dirent.name : `${relPrefix}/${dirent.name}`;
    await processScratchDirent(ctx, { dirent, absPath, relPath, depth });
  }
}

export async function listScratchFiles(
  scratchDir: string,
): Promise<readonly ScratchFileEntry[]> {
  let rootReal: string;
  try {
    rootReal = await realpath(scratchDir);
  } catch {
    return [];
  }
  const rootInfo = await stat(rootReal).catch(() => null);
  if (rootInfo === null || !rootInfo.isDirectory()) return [];

  const ctx: WalkContext = {
    rootReal,
    visitedDirs: new Set([rootReal]),
    entries: [],
  };
  await walkScratchDir(ctx, rootReal, "", 0);
  ctx.entries.sort((a, b) => {
    const timeDiff = b.updatedAt.localeCompare(a.updatedAt);
    return timeDiff === 0
      ? a.relativePath.localeCompare(b.relativePath)
      : timeDiff;
  });
  return ctx.entries;
}

export async function readScratchFile(
  scratchDir: string,
  relativePath: string,
): Promise<ScratchFileContent> {
  const { normalizedRel, targetReal, info } = await resolveScratchFilePath(
    scratchDir,
    relativePath,
  );
  const updatedAt = info.mtime.toISOString();
  if (isBinaryExtension(targetReal)) {
    return {
      relativePath: normalizedRel,
      content: "",
      sizeBytes: info.size,
      updatedAt,
      truncated: false,
      isBinary: true,
    };
  }

  const bytesToRead = Math.min(info.size, MAX_READ_BYTES);
  const bytes =
    bytesToRead === 0
      ? new Uint8Array(0)
      : await Bun.file(targetReal).slice(0, bytesToRead).bytes();
  if (hasNulByte(bytes)) {
    return {
      relativePath: normalizedRel,
      content: "",
      sizeBytes: info.size,
      updatedAt,
      truncated: false,
      isBinary: true,
    };
  }

  return {
    relativePath: normalizedRel,
    content: new TextDecoder("utf-8").decode(bytes),
    sizeBytes: info.size,
    updatedAt,
    truncated: info.size > MAX_READ_BYTES,
    isBinary: false,
  };
}
