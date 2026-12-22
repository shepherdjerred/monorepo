import { lstat, stat } from "node:fs/promises";
import path from "node:path";
import { formatDurationCompact } from "#lib/tend/paths.ts";
import type { CommandRunner } from "#lib/tend/types.ts";
import type {
  WorktreeDecision,
  WorktreePrState,
} from "#lib/tend/worktrees-policy.ts";

export async function mtimeMsIfExists(targetPath: string): Promise<number> {
  try {
    const info = await stat(targetPath);
    return info.mtimeMs;
  } catch {
    return 0;
  }
}

async function nearestExistingAncestorMtimeMs(
  wtPath: string,
  missingPath: string,
): Promise<number> {
  let dir = path.dirname(missingPath);
  while (dir.length > wtPath.length && dir.startsWith(wtPath)) {
    const mtimeMs = await mtimeMsIfExists(dir);
    if (mtimeMs > 0) {
      return mtimeMs;
    }
    dir = path.dirname(dir);
  }
  return mtimeMsIfExists(wtPath);
}

async function newestChangedPathMtimeMs(
  wtPath: string,
  relativePaths: readonly string[],
): Promise<number> {
  let newest = 0;
  for (const relativePath of relativePaths) {
    const target = path.join(wtPath, relativePath);
    try {
      const info = await lstat(target);
      newest = Math.max(newest, info.mtimeMs);
    } catch {
      // A deleted path: the nearest directory that still exists records
      // when, since removing an entry moves its directory's mtime.
      newest = Math.max(
        newest,
        await nearestExistingAncestorMtimeMs(wtPath, target),
      );
    }
  }
  return newest;
}

export async function batchReadCommitEpochs(
  repoPath: string,
  headShas: readonly string[],
  runner: CommandRunner,
): Promise<ReadonlyMap<string, number>> {
  const unique = [
    ...new Set(headShas.filter((sha) => /^[0-9a-f]{7,40}$/iu.test(sha))),
  ];
  const epochs = new Map<string, number>();
  if (unique.length === 0) {
    return epochs;
  }
  const res = await runner(
    ["git", "show", "-s", "--format=%H %ct", ...unique],
    { cwd: repoPath, timeoutMs: 5000 },
  );
  if (res.exitCode !== 0) {
    return epochs;
  }
  for (const line of res.stdout.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const space = trimmed.indexOf(" ");
    if (space <= 0) continue;
    const sha = trimmed.slice(0, space);
    const epochSec = Number(trimmed.slice(space + 1));
    if (Number.isFinite(epochSec) && epochSec > 0) {
      epochs.set(sha, epochSec * 1000);
    }
  }
  return epochs;
}

export async function readCheapWorktreeMtimesMs(options: {
  readonly wtPath: string;
  readonly gitDir: string;
}): Promise<number> {
  const [wtMtime, dotGitMtime, headMtime, headLogMtime] = await Promise.all([
    mtimeMsIfExists(options.wtPath),
    mtimeMsIfExists(path.join(options.wtPath, ".git")),
    mtimeMsIfExists(path.join(options.gitDir, "HEAD")),
    mtimeMsIfExists(path.join(options.gitDir, "logs", "HEAD")),
  ]);
  return Math.max(wtMtime, dotGitMtime, headMtime, headLogMtime);
}

export async function readCommitEpochMs(
  wtPath: string,
  runner: CommandRunner,
  knownCommitEpochMs?: number,
): Promise<number> {
  if (knownCommitEpochMs !== undefined) {
    return knownCommitEpochMs;
  }
  const logRes = await runner(["git", "log", "-1", "--format=%ct"], {
    cwd: wtPath,
    timeoutMs: 3000,
  });
  const rawEpoch = Number(logRes.stdout.trim());
  return logRes.exitCode === 0 && Number.isFinite(rawEpoch) && rawEpoch > 0
    ? rawEpoch * 1000
    : 0;
}

export async function evaluateRecentCheapActivity(options: {
  readonly wtPath: string;
  readonly gitDir: string;
  readonly headSha: string;
  readonly commitEpochsBySha: ReadonlyMap<string, number> | undefined;
  readonly prState: WorktreePrState;
  readonly nowMs: number;
  readonly minAgeMs: number;
}): Promise<{
  readonly knownCheapMtimeMs: number;
  readonly knownCommitEpochMs: number | undefined;
  readonly recentDecision: WorktreeDecision | null;
}> {
  const knownCheapMtimeMs = await readCheapWorktreeMtimesMs({
    wtPath: options.wtPath,
    gitDir: options.gitDir,
  });
  const knownCommitEpochMs = options.commitEpochsBySha?.get(options.headSha);
  const cheapActivityMs = Math.max(knownCheapMtimeMs, knownCommitEpochMs ?? 0);
  if (
    options.prState !== "unknown" &&
    cheapActivityMs > 0 &&
    Math.max(0, options.nowMs - cheapActivityMs) < options.minAgeMs
  ) {
    const idleMs = Math.max(0, options.nowMs - cheapActivityMs);
    return {
      knownCheapMtimeMs,
      knownCommitEpochMs,
      recentDecision: {
        action: "keep",
        category: "recent activity",
        reason: `last activity ${formatDurationCompact(idleMs)} ago (under ${formatDurationCompact(options.minAgeMs)})`,
        preserve: [],
        deleteBranch: "none",
        unlock: false,
      },
    };
  }
  return { knownCheapMtimeMs, knownCommitEpochMs, recentDecision: null };
}

/**
 * Newest sign of work in a worktree. The index is deliberately not a signal:
 * an ordinary `git status` rewrites it, so it says when the tree was last
 * looked at, not when it was last worked in.
 */
export async function computeWorktreeLastActivityMs(options: {
  readonly wtPath: string;
  readonly gitDir: string;
  readonly runner: CommandRunner;
  readonly changedPaths?: readonly string[] | undefined;
  readonly knownCommitEpochMs?: number | undefined;
  readonly knownCheapMtimeMs?: number | undefined;
}): Promise<{
  readonly lastActivityMs: number;
  readonly commitEpochMs: number;
}> {
  const [cheapMtime, changedMtime, commitEpochMs] = await Promise.all([
    options.knownCheapMtimeMs === undefined
      ? readCheapWorktreeMtimesMs({
          wtPath: options.wtPath,
          gitDir: options.gitDir,
        })
      : Promise.resolve(options.knownCheapMtimeMs),
    newestChangedPathMtimeMs(options.wtPath, options.changedPaths ?? []),
    readCommitEpochMs(
      options.wtPath,
      options.runner,
      options.knownCommitEpochMs,
    ),
  ]);
  return {
    lastActivityMs: Math.max(cheapMtime, changedMtime, commitEpochMs),
    commitEpochMs,
  };
}
