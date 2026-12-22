import { rm } from "node:fs/promises";
import { normalizeHostPath } from "#lib/tend/paths.ts";
import type { CommandRunner } from "#lib/tend/types.ts";
import {
  directoryExists,
  isGitPathTooLongDeletionError,
  parsePorcelainWorktrees,
} from "#lib/tend/worktrees-git.ts";
import { readWorktreeStatus } from "#lib/tend/worktrees-status.ts";

export type RemovalResult = {
  readonly ok: boolean;
  readonly detail?: string | undefined;
};

async function isWorktreeClean(
  wtPath: string,
  runner: CommandRunner,
): Promise<boolean> {
  const status = await readWorktreeStatus(wtPath, runner, "all");
  return status.kind === "clean";
}

const WORKTREE_REMOVE_TIMEOUT_POSIX_MS = 600_000;
const WORKTREE_REMOVE_TIMEOUT_WIN32_MS = 900_000;

async function confirmRemovalCompletedAfterTimeout(options: {
  readonly repoPath: string;
  readonly wtPath: string;
  readonly runner: CommandRunner;
  readonly platform: NodeJS.Platform;
}): Promise<boolean> {
  if (await directoryExists(options.wtPath)) {
    return false;
  }
  const normalizedTarget = normalizeHostPath(options.wtPath, options.platform);
  const checkListed = async (): Promise<"gone" | "prunable" | "present"> => {
    const listRes = await options.runner(
      ["git", "worktree", "list", "--porcelain"],
      { cwd: options.repoPath, timeoutMs: 5000 },
    );
    if (listRes.exitCode !== 0) {
      return "present";
    }
    const match = parsePorcelainWorktrees(listRes.stdout).find(
      (entry) =>
        normalizeHostPath(entry.path, options.platform) === normalizedTarget,
    );
    if (match === undefined) {
      return "gone";
    }
    return match.prunable ? "prunable" : "present";
  };

  const state = await checkListed();
  if (state === "gone") {
    return true;
  }
  if (state === "prunable") {
    await options.runner(["git", "worktree", "prune"], {
      cwd: options.repoPath,
      timeoutMs: 5000,
    });
    return (await checkListed()) === "gone";
  }
  return false;
}

export async function removeWorktreeDirectory(options: {
  readonly repoPath: string;
  readonly wtPath: string;
  /** Uncommitted work is already in a rescue ref. */
  readonly snapshotted: boolean;
  readonly runner: CommandRunner;
  readonly platform: NodeJS.Platform;
}): Promise<RemovalResult> {
  const { repoPath, wtPath, snapshotted, runner, platform } = options;
  const timeoutMs =
    platform === "win32"
      ? WORKTREE_REMOVE_TIMEOUT_WIN32_MS
      : WORKTREE_REMOVE_TIMEOUT_POSIX_MS;
  const rmRes = await runner(
    ["git", "worktree", "remove", ...(snapshotted ? ["--force"] : []), wtPath],
    { cwd: repoPath, timeoutMs },
  );
  if (rmRes.exitCode === 0) {
    return { ok: true };
  }
  // On Windows, deleting a large node_modules tree can finish right as the
  // timeout signal (SIGTERM -> 143 or 124) arrives. Re-check disk + git
  // metadata before reporting a false failure (AI-944).
  const mayHaveTimedOut =
    rmRes.timedOut === true || rmRes.exitCode === 143 || rmRes.exitCode === 124;
  if (
    mayHaveTimedOut &&
    (await confirmRemovalCompletedAfterTimeout({
      repoPath,
      wtPath,
      runner,
      platform,
    }))
  ) {
    return { ok: true };
  }
  // Git cannot unlink over-long paths. Deleting the tree directly is safe
  // only when nothing in it is unsaved.
  const canDeleteDirectly =
    isGitPathTooLongDeletionError(rmRes.stderr) &&
    (snapshotted || (await isWorktreeClean(wtPath, runner)));
  if (!canDeleteDirectly) {
    const detail =
      rmRes.stderr.trim() ||
      `git worktree remove exited ${String(rmRes.exitCode)}`;
    // Git may have deleted part of the tree, or its own metadata, before it
    // gave up. Nothing here can prove the rest is disposable, so it stays.
    return {
      ok: false,
      detail: isGitPathTooLongDeletionError(rmRes.stderr)
        ? `${detail}; ${wtPath} may be partly removed and was left for a manual check`
        : detail,
    };
  }
  try {
    await rm(wtPath, { recursive: true, force: true });
    await runner(["git", "worktree", "prune"], {
      cwd: repoPath,
      timeoutMs: 5000,
    });
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
