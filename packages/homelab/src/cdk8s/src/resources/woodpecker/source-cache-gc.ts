import { lstat, readdir, rm } from "node:fs/promises";
import nodePath from "node:path";
const { join } = nodePath;

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const TARGET_BYTES = 8 * 1024 ** 3;

async function directoryBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("Source cache GC refuses symlinks");
    const info = await lstat(path);
    bytes += entry.isDirectory() ? await directoryBytes(path) : info.size;
  }
  return bytes;
}

async function versionExists(version: string): Promise<boolean> {
  // A newly mounted claim has no v1 directory until its first cache write.
  try {
    const info = await lstat(version);
    if (!info.isDirectory())
      throw new Error("Invalid source cache version directory");
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

type Candidate = { path: string; touched: number; bytes: number };

/**
 * List one repository's snapshots for collection, removing abandoned ones.
 *
 * Every checkout holds the GC lock shared for its whole run, and the caller
 * holds it exclusively, so nothing is being written now. An in-progress copy
 * belongs to a killed writer and a published snapshot without a manifest to an
 * interrupted collection. Neither can be read, and a dead copy's reservation
 * counts against the checkout's publication ceiling until removed, so both go
 * whatever their age.
 */
async function scanRepository(directory: string) {
  const candidates: Candidate[] = [];
  let abandoned = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !/^[a-f\d]{40}(?:\.tmp-[a-f\d-]{36})?$/u.test(entry.name)
    )
      throw new Error("Unexpected source cache snapshot directory");
    const path = join(directory, entry.name);
    if (
      entry.name.includes(".tmp-") ||
      !(await Bun.file(join(path, "manifest.json")).exists())
    ) {
      await rm(path, { recursive: true });
      abandoned++;
    } else {
      const info = await lstat(path);
      candidates.push({
        path,
        touched: info.mtimeMs,
        bytes: await directoryBytes(path),
      });
    }
  }
  return { candidates, abandoned };
}

export async function collectSourceCache(
  root: string,
  now = Date.now(),
  targetBytes = TARGET_BYTES,
) {
  const version = join(root, "v1");
  if (!(await versionExists(version)))
    return { removed: 0, abandoned: 0, retainedBytes: 0 };
  const candidates: Candidate[] = [];
  let abandoned = 0;
  for (const repo of await readdir(version, { withFileTypes: true })) {
    if (!repo.isDirectory() || !/^[a-f\d]{64}$/u.test(repo.name))
      throw new Error("Unexpected source cache repository directory");
    const scanned = await scanRepository(join(version, repo.name));
    candidates.push(...scanned.candidates);
    abandoned += scanned.abandoned;
  }
  let retainedBytes = candidates.reduce(
    (total, entry) => total + entry.bytes,
    0,
  );
  let removed = 0;
  for (const entry of candidates.toSorted((a, b) => a.touched - b.touched)) {
    if (now - entry.touched < RETENTION_MS && retainedBytes <= targetBytes)
      continue;
    await rm(entry.path, { recursive: true });
    retainedBytes -= entry.bytes;
    removed++;
  }
  return { removed, abandoned, retainedBytes };
}

// The Temporal activity invokes this under the same exclusive GC lock that
// trusted clones hold shared. Never unlink the lock or collect an active copy.
if (import.meta.main) {
  for (const root of ["/woodpecker/source-main", "/woodpecker/source-pr"]) {
    console.log(JSON.stringify({ root, ...(await collectSourceCache(root)) }));
  }
}
