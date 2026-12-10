import path from "node:path";
import { z } from "zod";
import type { HistoryPaths } from "#lib/history/paths.ts";
import {
  filesUnder,
  readImmutableDatabase,
  requireTables,
  rows,
} from "#lib/history/sources-shared.ts";
import { codexThreadItems, type CodexItem } from "./codex.ts";

/**
 * Codex's live thread store. `thread_history_*.sqlite` holds each thread's
 * items but no working directory; `state_<version>.sqlite` holds one
 * `threads` row per thread with its `cwd`, title, and branch. The legacy
 * `local_thread_catalog` (codex-dev.db) stopped receiving threads, so the
 * state database is the only local source that ties a thread to a workspace.
 */

const THREAD_HISTORY_FILE = /thread_history_.*\.sqlite$/u;
const STATE_FILE = /^state_(\d+)\.sqlite$/u;

export function isCodexThreadHistoryFile(file: string): boolean {
  return THREAD_HISTORY_FILE.test(file);
}

function stateVersion(file: string): number | null {
  const match = STATE_FILE.exec(path.basename(file));
  return match?.[1] === undefined ? null : Number(match[1]);
}

/** State databases in ascending schema version, so newer rows win. */
export function codexStateFiles(files: readonly string[]): string[] {
  return files
    .flatMap((file) => {
      const version = stateVersion(file);
      return version === null ? [] : [{ file, version }];
    })
    .sort((a, b) => a.version - b.version)
    .map((entry) => entry.file);
}

function openCodexState(
  file: string,
): ReturnType<typeof readImmutableDatabase> {
  return readImmutableDatabase(file, "Codex state");
}

/** Every thread's working directory, keyed by thread id. */
export async function readCodexThreadWorkspaces(
  stateFiles: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const workspaces = new Map<string, string>();
  for (const file of stateFiles) {
    const database = await openCodexState(file);
    try {
      requireTables(database, "Codex state", ["threads"]);
      for (const row of rows(
        database,
        "SELECT id, cwd FROM threads ORDER BY id",
        z.object({ id: z.string(), cwd: z.string() }),
      )) {
        // A newer state database's row replaces an older one, including
        // when it no longer records a cwd.
        if (row.cwd.length > 0) {
          workspaces.set(row.id, row.cwd);
        } else {
          workspaces.delete(row.id);
        }
      }
    } finally {
      database.close();
    }
  }
  return workspaces;
}

type CodexStateThread = {
  readonly cwd: string | null;
  readonly title: string | null;
  readonly gitBranch: string | null;
};

const StateThreadRowSchema = z.object({
  cwd: z.string(),
  title: z.string(),
  git_branch: z.string().nullable(),
});

async function readCodexStateThread(
  stateFiles: readonly string[],
  threadId: string,
): Promise<CodexStateThread | null> {
  let found: CodexStateThread | null = null;
  for (const file of stateFiles) {
    const database = await openCodexState(file);
    try {
      requireTables(database, "Codex state", ["threads"]);
      const [row] = rows(
        database,
        "SELECT cwd, title, git_branch FROM threads WHERE id = ?",
        StateThreadRowSchema,
        [threadId],
      );
      if (row !== undefined) {
        found = {
          cwd: row.cwd.length > 0 ? row.cwd : null,
          title: row.title.trim().length > 0 ? row.title : null,
          gitBranch: row.git_branch,
        };
      }
    } finally {
      database.close();
    }
  }
  return found;
}

export type CodexThreadLocation = CodexStateThread & {
  /** The `thread_history_*.sqlite` file holding the thread's items. */
  readonly filePath: string;
  readonly item: CodexItem;
};

/**
 * Finds one thread by id without scanning every rollout: an indexed lookup
 * in each thread-history database, plus its state row. When several
 * thread-history databases hold the thread, the most recently updated wins.
 */
export async function findCodexThread(
  paths: HistoryPaths,
  threadId: string,
): Promise<CodexThreadLocation | null> {
  const files = await filesUnder(paths.codexDir);
  let located: { readonly filePath: string; readonly item: CodexItem } | null =
    null;
  for (const file of files.filter((entry) => isCodexThreadHistoryFile(entry))) {
    const [item] = await codexThreadItems(file, [threadId]);
    if (
      item !== undefined &&
      (located === null || item.updatedAtMs > located.item.updatedAtMs)
    ) {
      located = { filePath: file, item };
    }
  }
  if (located === null) {
    return null;
  }
  const state = await readCodexStateThread(codexStateFiles(files), threadId);
  return {
    ...located,
    cwd: state?.cwd ?? null,
    title: state?.title ?? null,
    gitBranch: state?.gitBranch ?? null,
  };
}
