import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  SNAPSHOT_V2_DIRECTORY,
  SNAPSHOT_V2_GUARD_HINT,
  SNAPSHOT_V2_GUARD_MARKER,
  SNAPSHOT_V2_MAX_CHANGED_FILES,
  SNAPSHOT_V2_MIN_KEPT_SHARE,
} from "@scout-for-lol/data/meta/snapshot-v2-budget.ts";
import type { SnapshotTexts } from "./snapshot-v2-files.ts";
import { SNAPSHOT_V2_INDEX_PATH } from "./snapshot-v2-schema.ts";

/**
 * Write and read the committed snapshot directory. The directory is replaced
 * wholesale, so a matchup the API no longer lists does not linger.
 */

const SNAPSHOT_DIRECTORY_NAME = path.basename(SNAPSHOT_V2_DIRECTORY);

/** The directory name is checked before anything under it is removed. */
function assertSnapshotDirectory(directory: string): void {
  if (
    !path.isAbsolute(directory) ||
    path.basename(directory) !== SNAPSHOT_DIRECTORY_NAME
  ) {
    throw new Error(
      `Refusing to replace ${directory}: expected an absolute path ending in ${SNAPSHOT_DIRECTORY_NAME}`,
    );
  }
}

export async function writeSnapshotDirectory(
  directory: string,
  files: SnapshotTexts,
): Promise<void> {
  assertSnapshotDirectory(directory);
  await rm(directory, { recursive: true, force: true });
  for (const [relative, content] of files) {
    const target = path.join(directory, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await Bun.write(target, content);
  }
}

/** The directory's JSON files; a directory that does not exist yet holds none. */
export async function readSnapshotDirectory(
  directory: string,
): Promise<Map<string, string>> {
  assertSnapshotDirectory(directory);
  const files = new Map<string, string>();
  try {
    await readdir(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return files;
    }
    throw error;
  }
  const glob = new Bun.Glob("**/*.json");
  for await (const relative of glob.scan({ cwd: directory })) {
    // Snapshot paths use "/" on every platform; the glob uses the platform's.
    files.set(
      relative.replaceAll(path.sep, "/"),
      await Bun.file(path.join(directory, relative)).text(),
    );
  }
  return files;
}

export type SnapshotChangeSet = {
  added: string[];
  modified: string[];
  removed: string[];
};

/** What replacing the files in `existing` with `next` adds, rewrites and removes. */
export function snapshotChangeSet(
  existing: SnapshotTexts,
  next: SnapshotTexts,
): SnapshotChangeSet {
  const changes: SnapshotChangeSet = { added: [], modified: [], removed: [] };
  for (const [relative, content] of next) {
    const before = existing.get(relative);
    if (before === undefined) changes.added.push(relative);
    else if (before !== content) changes.modified.push(relative);
  }
  for (const relative of existing.keys()) {
    if (!next.has(relative)) changes.removed.push(relative);
  }
  return changes;
}

export function changedFileCount(changes: SnapshotChangeSet): number {
  return (
    changes.added.length + changes.modified.length + changes.removed.length
  );
}

/** A refresh that would change more files than a pull request can carry fails, never truncates. */
export function assertChangeSetWithinLimit(
  changes: SnapshotChangeSet,
  limit: number = SNAPSHOT_V2_MAX_CHANGED_FILES,
): void {
  const count = changedFileCount(changes);
  if (count > limit) {
    throw new Error(
      `Champion meta snapshot refresh would change ${count.toString()} files (${changes.added.length.toString()} added, ${changes.modified.length.toString()} rewritten, ${changes.removed.length.toString()} removed), over the limit of ${limit.toString()} a pull request can carry.\n${SNAPSHOT_V2_GUARD_MARKER}: ${SNAPSHOT_V2_GUARD_HINT}`,
    );
  }
}

function championCount(files: SnapshotTexts): number {
  return [...files.keys()].filter((file) => file.startsWith("champions/"))
    .length;
}

/** Only what the role check reads, so a new index format can replace an old one. */
const RoleCountIndexSchema = z.object({
  context: z.object({ patch: z.string() }).nullable(),
  champions: z.array(z.object({ roles: z.array(z.unknown()) })),
});

/** The index's patch and role count; undefined when no index was committed. */
function rolesOf(
  files: SnapshotTexts,
): { patch: string | undefined; roles: number } | undefined {
  const text = files.get(SNAPSHOT_V2_INDEX_PATH);
  if (text === undefined) return undefined;
  const index = RoleCountIndexSchema.parse(JSON.parse(text));
  return {
    patch: index.context?.patch,
    roles: index.champions.reduce((sum, { roles }) => sum + roles.length, 0),
  };
}

/**
 * A refresh that would empty the public champion pages, or remove many, fails.
 * Every role has its own page too, but a new patch starts with few of them, so
 * roles are compared only within a patch.
 */
export function assertPagesKept(
  existing: SnapshotTexts,
  next: SnapshotTexts,
): void {
  const champions = championCount(next);
  if (champions === 0) refuseSmaller("champions", championCount(existing), 0);
  assertShareKept("champions", championCount(existing), champions);
  const before = rolesOf(existing);
  const after = rolesOf(next);
  if (before === undefined || after === undefined) return;
  if (before.patch !== after.patch) return;
  assertShareKept("roles", before.roles, after.roles);
}

function assertShareKept(what: string, before: number, after: number): void {
  if (after < before * SNAPSHOT_V2_MIN_KEPT_SHARE)
    refuseSmaller(what, before, after);
}

function refuseSmaller(what: string, before: number, after: number): never {
  throw new Error(
    `Champion meta snapshot refresh has ${after.toString()} ${what}, and the committed snapshot has ${before.toString()}. The meta API probably has only part of its data. Nothing was written. To accept a smaller snapshot, delete the committed directory, run the refresh by hand and commit the result. An empty snapshot is always refused.\n${SNAPSHOT_V2_GUARD_MARKER}`,
  );
}

/**
 * Replace the committed snapshot directory with `files`, after checking the
 * change set against `limit` (the production limit unless a caller passes
 * another, as tests do) and that it keeps enough pages. Both are checked
 * before anything is removed, so a refused refresh leaves the directory as it
 * was.
 */
export async function refreshSnapshotDirectory(
  directory: string,
  files: SnapshotTexts,
  limit: number = SNAPSHOT_V2_MAX_CHANGED_FILES,
): Promise<SnapshotChangeSet> {
  const existing = await readSnapshotDirectory(directory);
  const changes = snapshotChangeSet(existing, files);
  assertChangeSetWithinLimit(changes, limit);
  assertPagesKept(existing, files);
  await writeSnapshotDirectory(directory, files);
  return changes;
}
