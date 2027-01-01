import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

export const BRAIN_DOC_NAMES = [
  "MEMORY.md",
  "SOUL.md",
  "HEARTBEAT.md",
  "PROACTIVE_PREFERENCES.md",
] as const;

export const BrainDocNameSchema = z.enum(BRAIN_DOC_NAMES);
export type BrainDocName = z.infer<typeof BrainDocNameSchema>;

export const MAX_BRAIN_DOC_BYTES = 128 * 1024;

export type BrainDocEntry = {
  readonly name: BrainDocName;
  readonly content: string;
  readonly bytes: number;
  readonly updatedAt: string | null;
  readonly hasBackup: boolean;
  readonly backupUpdatedAt: string | null;
};

export type BrainSkillContent = {
  readonly filename: string;
  readonly content: string;
  readonly bytes: number;
  readonly source: "builtin" | "local";
  readonly displayPath: string;
  readonly updatedAt: string | null;
  readonly hasBackup: boolean;
};

export type DeleteBrainSkillResult = {
  readonly deleted: true;
  readonly filename: string;
  readonly fellBackToBuiltin: boolean;
};

const ErrnoSchema = z.object({ code: z.string().optional() });

function getErrnoCode(error: unknown): string | undefined {
  const parsed = ErrnoSchema.safeParse(error);
  return parsed.success ? parsed.data.code : undefined;
}

function isMissingPathError(error: unknown): boolean {
  const code = getErrnoCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function assertBrainDocName(name: string): BrainDocName {
  const parsed = BrainDocNameSchema.safeParse(name);
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Unsupported brain document: ${name}`,
    });
  }
  return parsed.data;
}

export function assertValidSkillFilename(filename: string): string {
  const trimmed = filename.trim();
  if (
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    !/^[\w.-]+\.md$/u.test(trimmed)
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: String.raw`Invalid skill filename (must match /^[\w.-]+\.md$/ with no path separators)`,
    });
  }
  return trimmed;
}

function assertContentSize(content: string, label: string): void {
  if (Buffer.byteLength(content, "utf8") > MAX_BRAIN_DOC_BYTES) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${label} exceeds ${String(MAX_BRAIN_DOC_BYTES)} byte limit`,
    });
  }
}

async function ignoreMissingPath<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

async function statFileOrNull(filePath: string) {
  const info = await ignoreMissingPath(() => stat(filePath));
  return info?.isFile() === true ? info : null;
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function writeFileAtomic(
  targetPath: string,
  content: string,
): Promise<void> {
  const tmpPath = `${targetPath}.tmp.${crypto.randomUUID()}`;
  try {
    await writeFile(tmpPath, content, "utf8");
    await rename(tmpPath, targetPath);
  } catch (error) {
    try {
      await rm(tmpPath, { force: true });
    } catch (cleanupError) {
      console.warn(
        `[iris-brain-files] failed to remove temp file ${tmpPath}:`,
        cleanupError,
      );
    }
    throw error;
  }
}

function isInsideDir(realDir: string, realTarget: string): boolean {
  const allowedPrefix = realDir.endsWith(path.sep)
    ? realDir
    : `${realDir}${path.sep}`;
  return realTarget.startsWith(allowedPrefix);
}

export async function readBrainDoc(
  irisHome: string,
  name: BrainDocName,
): Promise<BrainDocEntry> {
  const safeName = assertBrainDocName(name);
  const docPath = path.join(irisHome, safeName);
  const backupPath = path.join(irisHome, `${safeName}.last_good`);
  const [docStat, backupStat] = await Promise.all([
    statFileOrNull(docPath),
    statFileOrNull(backupPath),
  ]);
  const content =
    docStat === null ? "" : ((await readOptionalUtf8(docPath)) ?? "");
  return {
    name: safeName,
    content,
    bytes: Buffer.byteLength(content, "utf8"),
    updatedAt: docStat === null ? null : docStat.mtime.toISOString(),
    hasBackup: backupStat !== null,
    backupUpdatedAt:
      backupStat === null ? null : backupStat.mtime.toISOString(),
  };
}

export async function listBrainDocs(
  irisHome: string,
): Promise<readonly BrainDocEntry[]> {
  return Promise.all(
    BRAIN_DOC_NAMES.map((name) => readBrainDoc(irisHome, name)),
  );
}

export async function saveBrainDoc(
  irisHome: string,
  name: BrainDocName,
  content: string,
): Promise<BrainDocEntry> {
  const safeName = assertBrainDocName(name);
  assertContentSize(content, safeName);
  await mkdir(irisHome, { recursive: true });
  const docPath = path.join(irisHome, safeName);
  const backupPath = path.join(irisHome, `${safeName}.last_good`);

  const existing = await readOptionalUtf8(docPath);
  if (existing !== null) {
    await writeFileAtomic(backupPath, existing);
  }

  await writeFileAtomic(docPath, content);
  return readBrainDoc(irisHome, safeName);
}

export async function restoreBrainDoc(
  irisHome: string,
  name: BrainDocName,
): Promise<BrainDocEntry> {
  const safeName = assertBrainDocName(name);
  const docPath = path.join(irisHome, safeName);
  const backupPath = path.join(irisHome, `${safeName}.last_good`);

  const backupContent = await readOptionalUtf8(backupPath);
  if (backupContent === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No backup found for ${safeName}`,
    });
  }

  await mkdir(irisHome, { recursive: true });
  await writeFileAtomic(docPath, backupContent);
  return readBrainDoc(irisHome, safeName);
}

async function readConfinedSkillFromDir(
  skillsDir: string,
  filename: string,
  source: "builtin" | "local",
): Promise<BrainSkillContent | null> {
  const realSkillsDir = await ignoreMissingPath(() => realpath(skillsDir));
  if (realSkillsDir === null) return null;

  const candidatePath = path.join(skillsDir, filename);
  const realTarget = await ignoreMissingPath(() => realpath(candidatePath));
  if (realTarget === null) return null;

  if (!isInsideDir(realSkillsDir, realTarget)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Skill path escapes skills directory",
    });
  }

  const info = await statFileOrNull(realTarget);
  if (info === null) return null;

  const content = await readFile(realTarget, "utf8");
  const backupStat =
    source === "local"
      ? await statFileOrNull(path.join(skillsDir, `${filename}.last_good`))
      : null;
  return {
    filename,
    content,
    bytes: Buffer.byteLength(content, "utf8"),
    source,
    displayPath:
      source === "builtin"
        ? `~/.iris/app/skills/${filename}`
        : `~/.iris/skills/${filename}`,
    updatedAt: info.mtime.toISOString(),
    hasBackup: backupStat !== null,
  };
}

export async function readBrainSkill(
  irisHome: string,
  filename: string,
): Promise<BrainSkillContent> {
  const safeName = assertValidSkillFilename(filename);
  const localDir = path.resolve(irisHome, "skills");
  const localSkill = await readConfinedSkillFromDir(
    localDir,
    safeName,
    "local",
  );
  if (localSkill !== null) return localSkill;

  const builtinDir = path.resolve(irisHome, "app", "skills");
  const builtinSkill = await readConfinedSkillFromDir(
    builtinDir,
    safeName,
    "builtin",
  );
  if (builtinSkill !== null) return builtinSkill;

  throw new TRPCError({
    code: "NOT_FOUND",
    message: `Skill not found: ${safeName}`,
  });
}

async function assertConfinedWritableTarget(
  skillsDir: string,
  filename: string,
): Promise<string> {
  await mkdir(skillsDir, { recursive: true });
  const realSkillsDir = await realpath(skillsDir);
  const targetPath = path.join(realSkillsDir, filename);
  const existingStat = await ignoreMissingPath(() => lstat(targetPath));
  if (existingStat !== null) {
    if (existingStat.isSymbolicLink()) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Refusing to overwrite symlinked skill file",
      });
    }
    const realTarget = await realpath(targetPath);
    if (!isInsideDir(realSkillsDir, realTarget)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Skill path escapes skills directory",
      });
    }
  }
  return targetPath;
}

export async function saveBrainSkill(
  irisHome: string,
  filename: string,
  content: string,
): Promise<BrainSkillContent> {
  const safeName = assertValidSkillFilename(filename);
  assertContentSize(content, safeName);
  const skillsDir = path.resolve(irisHome, "skills");
  const targetPath = await assertConfinedWritableTarget(skillsDir, safeName);

  const existing = await readOptionalUtf8(targetPath);
  if (existing !== null) {
    await writeFileAtomic(`${targetPath}.last_good`, existing);
  }
  await writeFileAtomic(targetPath, content);

  const saved = await readConfinedSkillFromDir(skillsDir, safeName, "local");
  if (saved === null) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Saved skill could not be read back: ${safeName}`,
    });
  }
  return saved;
}

export async function deleteBrainSkill(
  irisHome: string,
  filename: string,
): Promise<DeleteBrainSkillResult> {
  const safeName = assertValidSkillFilename(filename);
  const skillsDir = path.resolve(irisHome, "skills");
  const realSkillsDir = await ignoreMissingPath(() => realpath(skillsDir));
  const builtinExists =
    (await readConfinedSkillFromDir(
      path.resolve(irisHome, "app", "skills"),
      safeName,
      "builtin",
    )) !== null;

  if (realSkillsDir === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: builtinExists
        ? `"${safeName}" is a built-in skill with no local override to delete.`
        : `Local skill not found: ${safeName}`,
    });
  }

  const targetPath = path.join(realSkillsDir, safeName);
  const info = await ignoreMissingPath(() => lstat(targetPath));
  if (info === null || !info.isFile()) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: builtinExists
        ? `"${safeName}" is a built-in skill with no local override to delete.`
        : `Local skill not found: ${safeName}`,
    });
  }

  const realTarget = await realpath(targetPath);
  if (!isInsideDir(realSkillsDir, realTarget)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Skill path escapes skills directory",
    });
  }

  await rm(targetPath, { force: true });
  return {
    deleted: true,
    filename: safeName,
    fellBackToBuiltin: builtinExists,
  };
}
