import { constants, copyFile, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const MissingFileSchema = z.object({ code: z.literal("ENOENT") });

/** Rebuilt by a deploy, short-lived, or secret. */
const SKIPPED_TOP_LEVEL = new Set(["app", "cache", "run", "secrets"]);
/** Copied through SQLite instead, because a live database is never consistent. */
const DATABASE_FILE = /^index\.sqlite(?:-wal|-shm)?$/u;
const SCRATCH_PATH = /^chats\/(?:home|topics\/[^/]+)\/scratch\//u;
/** Most one chat may add from its scratch folder. Smaller files go first. */
const MAX_SCRATCH_BYTES_PER_CHAT = 50 * 1024 * 1024;

export type BackupFile = { readonly path: string; readonly bytes: number };

export type BackupFileList = {
  readonly files: readonly BackupFile[];
  readonly skippedScratch: readonly BackupFile[];
};

async function listFiles(root: string, dir: string): Promise<BackupFile[]> {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry): Promise<BackupFile[]> => {
      const relative = path.posix.join(dir, entry.name);
      if (dir === "" && SKIPPED_TOP_LEVEL.has(entry.name)) return [];
      if (dir === "" && DATABASE_FILE.test(entry.name)) return [];
      if (entry.isDirectory()) return await listFiles(root, relative);
      if (!entry.isFile()) return [];
      const { size } = await stat(path.join(root, relative));
      return [{ path: relative, bytes: size }];
    }),
  );
  return nested.flat();
}

/** List what a backup of the Iris home holds, and which scratch files it omits. */
export async function selectBackupFiles(
  irisHome: string,
): Promise<BackupFileList> {
  const all = await listFiles(irisHome, "");
  const files: BackupFile[] = [];
  const skippedScratch: BackupFile[] = [];
  const scratchBytes = new Map<string, number>();
  for (const file of all.toSorted((a, b) => a.bytes - b.bytes)) {
    const scratchDir = SCRATCH_PATH.exec(file.path)?.[0];
    if (scratchDir === undefined) {
      files.push(file);
      continue;
    }
    const total = (scratchBytes.get(scratchDir) ?? 0) + file.bytes;
    if (total > MAX_SCRATCH_BYTES_PER_CHAT) {
      skippedScratch.push(file);
      continue;
    }
    scratchBytes.set(scratchDir, total);
    files.push(file);
  }
  const byPath = (a: BackupFile, b: BackupFile) => a.path.localeCompare(b.path);
  return {
    files: files.toSorted(byPath),
    skippedScratch: skippedScratch.toSorted(byPath),
  };
}

/**
 * Copy the selected files and list the copies with their sizes. A file that was
 * deleted since the listing is left out. On APFS a copy shares the original's
 * disk blocks, so it is quick and takes no extra space.
 */
export async function stageBackupFiles(
  irisHome: string,
  staged: string,
  files: readonly BackupFile[],
): Promise<readonly BackupFile[]> {
  const folders = new Set(files.map((file) => path.posix.dirname(file.path)));
  await Promise.all(
    [...folders].map((dir) =>
      mkdir(path.join(staged, dir), { recursive: true }),
    ),
  );
  const copies = await Promise.all(
    files.map(async (file): Promise<readonly BackupFile[]> => {
      const target = path.join(staged, file.path);
      try {
        await copyFile(
          path.join(irisHome, file.path),
          target,
          constants.COPYFILE_FICLONE,
        );
      } catch (error) {
        if (MissingFileSchema.safeParse(error).success) return [];
        throw error;
      }
      const { size } = await stat(target);
      return [{ path: file.path, bytes: size }];
    }),
  );
  return copies.flat();
}
