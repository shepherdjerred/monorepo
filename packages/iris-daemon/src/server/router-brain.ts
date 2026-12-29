import {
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
import { irisTrpc } from "#src/server/router-helpers.ts";

export const BRAIN_DOC_NAMES = [
  "MEMORY.md",
  "SOUL.md",
  "HEARTBEAT.md",
  "PROACTIVE_PREFERENCES.md",
] as const;

export const BrainDocNameSchema = z.enum(BRAIN_DOC_NAMES);
export type BrainDocName = z.infer<typeof BrainDocNameSchema>;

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
  readonly updatedAt: string | null;
};

const ErrnoSchema = z.object({ code: z.string().optional() });
const MAX_BRAIN_DOC_BYTES = 128 * 1024;

function isEnoentError(error: unknown): boolean {
  const parsed = ErrnoSchema.safeParse(error);
  return parsed.success && parsed.data.code === "ENOENT";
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

function assertValidSkillFilename(filename: string): void {
  if (
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    !/^[\w.-]+\.md$/u.test(filename)
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Invalid skill filename",
    });
  }
}

async function statFileOrNull(filePath: string) {
  const info = await stat(filePath).catch(() => null);
  return info?.isFile() === true ? info : null;
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isEnoentError(error)) return null;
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
    await rm(tmpPath, { force: true }).catch(() => null);
    throw error;
  }
}

async function readBrainDocEntry(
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
    BRAIN_DOC_NAMES.map((name) => readBrainDocEntry(irisHome, name)),
  );
}

export async function saveBrainDoc(
  irisHome: string,
  name: BrainDocName,
  content: string,
): Promise<BrainDocEntry> {
  const safeName = assertBrainDocName(name);
  await mkdir(irisHome, { recursive: true });
  const docPath = path.join(irisHome, safeName);
  const backupPath = path.join(irisHome, `${safeName}.last_good`);

  const existing = await readOptionalUtf8(docPath);
  if (existing !== null) {
    await writeFileAtomic(backupPath, existing);
  }

  await writeFileAtomic(docPath, content);
  return readBrainDocEntry(irisHome, safeName);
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
  return readBrainDocEntry(irisHome, safeName);
}

async function readConfinedSkillFromDir(
  skillsDir: string,
  filename: string,
): Promise<BrainSkillContent | null> {
  const realSkillsDir = await realpath(skillsDir).catch(() => null);
  if (realSkillsDir === null) return null;

  const candidatePath = path.join(skillsDir, filename);
  const realTarget = await realpath(candidatePath).catch(() => null);
  if (realTarget === null) return null;

  const allowedPrefix = realSkillsDir.endsWith(path.sep)
    ? realSkillsDir
    : `${realSkillsDir}${path.sep}`;
  if (!realTarget.startsWith(allowedPrefix)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Skill path escapes skills directory",
    });
  }

  const info = await statFileOrNull(realTarget);
  if (info === null) return null;

  const content = await readFile(realTarget, "utf8");
  return {
    filename,
    content,
    updatedAt: info.mtime.toISOString(),
  };
}

export async function readBrainSkill(
  irisHome: string,
  filename: string,
): Promise<BrainSkillContent> {
  assertValidSkillFilename(filename);
  const candidateDirs = [
    path.resolve(irisHome, "skills"),
    path.resolve(irisHome, "app", "skills"),
  ];
  for (const skillsDir of candidateDirs) {
    const skill = await readConfinedSkillFromDir(skillsDir, filename);
    if (skill !== null) return skill;
  }

  throw new TRPCError({
    code: "NOT_FOUND",
    message: `Skill not found: ${filename}`,
  });
}

export function createBrainRouter() {
  return irisTrpc.router({
    listDocs: irisTrpc.procedure.query(async ({ ctx }) => ({
      docs: await listBrainDocs(ctx.config.irisHome),
    })),
    saveDoc: irisTrpc.procedure
      .input(
        z.object({
          name: BrainDocNameSchema,
          content: z.string().max(MAX_BRAIN_DOC_BYTES),
        }),
      )
      .mutation(({ ctx, input }) =>
        saveBrainDoc(ctx.config.irisHome, input.name, input.content),
      ),
    restoreDoc: irisTrpc.procedure
      .input(z.object({ name: BrainDocNameSchema }))
      .mutation(({ ctx, input }) =>
        restoreBrainDoc(ctx.config.irisHome, input.name),
      ),
    readSkill: irisTrpc.procedure
      .input(z.object({ filename: z.string().min(1).max(120) }))
      .query(({ ctx, input }) =>
        readBrainSkill(ctx.config.irisHome, input.filename),
      ),
  });
}
