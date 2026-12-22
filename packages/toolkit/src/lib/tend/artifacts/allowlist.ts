import { lstat, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  canonicalizeExistingPath,
  formatDurationCompact,
  isPathProtected,
  isUnderProtectedPrefix,
  normalizeHostPath,
  readSortedNames,
  statDirectoryMtime,
} from "#lib/tend/paths.ts";
import type {
  ClassifiedLease,
  LivenessSnapshot,
  TendActionOutcome,
  TendCandidate,
} from "#lib/tend/types.ts";

export async function isReparsePointOrSymlink(
  targetPath: string,
): Promise<boolean> {
  try {
    const info = await lstat(targetPath);
    return info.isSymbolicLink();
  } catch {
    return false;
  }
}

export async function computePathBytes(targetPath: string): Promise<number> {
  try {
    const info = await lstat(targetPath);
    if (info.isSymbolicLink()) {
      return 0;
    }
    if (info.isFile()) {
      return info.size;
    }
    if (!info.isDirectory()) {
      return 0;
    }
    let total = 0;
    const entries = await readdir(targetPath);
    for (const entry of entries) {
      total += await computePathBytes(path.join(targetPath, entry));
    }
    return total;
  } catch {
    return 0;
  }
}

export type AllowlistedPathCleanupResult = {
  readonly inspectedCount: number;
  readonly candidates: readonly TendCandidate[];
  readonly actions: readonly TendActionOutcome[];
  readonly reclaimedBytes: number;
};

export function buildProtectedSet(
  liveness: LivenessSnapshot,
  leases: readonly ClassifiedLease[],
): Set<string> {
  const set = new Set<string>(liveness.protectedPaths);
  for (const item of leases) {
    if (item.status !== "active") continue;
    if (item.lease.kind === "dir") {
      set.add(normalizeHostPath(item.lease.target, liveness.platform));
    }
    if (item.lease.worktree !== undefined) {
      set.add(normalizeHostPath(item.lease.worktree, liveness.platform));
    }
  }
  return set;
}

async function applyAllowlistedRemoval(
  candidate: TendCandidate,
  apply: boolean,
): Promise<TendActionOutcome> {
  if (!apply) {
    return { candidate, status: "planned" };
  }
  if (await isReparsePointOrSymlink(candidate.target)) {
    return {
      candidate,
      status: "skipped",
      detail: "refused to remove symlink or reparse point",
    };
  }
  try {
    await rm(candidate.target, { recursive: true, force: true });
    return { candidate, status: "removed" };
  } catch (error: unknown) {
    return {
      candidate,
      status: "failed",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Preview or remove an explicit allowlist of canonical temporary files or
 * generated cache directories after revalidating existence, reparse-point /
 * symlink boundaries, and live session holds (AI-1559).
 */
export async function sweepAllowlistedArtifactPaths(options: {
  readonly targets: readonly string[];
  readonly allowedRoots: readonly string[];
  readonly liveness: LivenessSnapshot;
  readonly leases?: readonly ClassifiedLease[] | undefined;
  readonly apply: boolean;
  readonly nowMs?: number | undefined;
}): Promise<AllowlistedPathCleanupResult> {
  const nowMs = options.nowMs ?? Date.now();
  const protectedPaths = buildProtectedSet(
    options.liveness,
    options.leases ?? [],
  );
  const canonicalRoots = await Promise.all(
    options.allowedRoots.map((root) =>
      canonicalizeExistingPath(root, options.liveness.platform),
    ),
  );
  const candidates: TendCandidate[] = [];
  const actions: TendActionOutcome[] = [];
  let inspectedCount = 0;
  let reclaimedBytes = 0;

  for (const rawTarget of options.targets) {
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(rawTarget);
    } catch {
      continue;
    }
    inspectedCount += 1;
    if (info.isSymbolicLink()) {
      continue;
    }
    const canonical = await canonicalizeExistingPath(
      rawTarget,
      options.liveness.platform,
    );
    const insideAllowedRoot = canonicalRoots.some(
      (root) =>
        root.length > 0 &&
        canonical !== root &&
        isUnderProtectedPrefix(canonical, [root], options.liveness.platform),
    );
    if (!insideAllowedRoot) {
      continue;
    }
    const held =
      isPathProtected(canonical, protectedPaths, options.liveness.platform) ||
      isUnderProtectedPrefix(
        canonical,
        options.liveness.forumNoticePaths,
        options.liveness.platform,
      );
    if (held) {
      continue;
    }
    const bytes = await computePathBytes(rawTarget);
    const ageMs = Math.max(0, nowMs - info.mtimeMs);
    const candidate: TendCandidate = {
      id: `allowlisted:${canonical}`,
      surface: "artifacts",
      kind: info.isDirectory() ? "allowlisted-cache-dir" : "allowlisted-file",
      target: rawTarget,
      reason: `allowlisted cleanup target (${formatDurationCompact(ageMs)} old)`,
      ageSeconds: Math.floor(ageMs / 1000),
      metadata: { bytes },
    };
    candidates.push(candidate);
    const action = await applyAllowlistedRemoval(candidate, options.apply);
    actions.push(action);
    if (action.status === "removed") {
      reclaimedBytes += bytes;
    }
  }

  return { inspectedCount, candidates, actions, reclaimedBytes };
}

const WORKTREE_TURBO_CACHE_MIN_AGE_MS = 48 * 60 * 60 * 1000;

async function latestTurboCacheTouchMs(
  cacheDir: string,
): Promise<number | null> {
  const baseMtime = await statDirectoryMtime(cacheDir);
  if (baseMtime === null) {
    return null;
  }
  let newest = baseMtime;
  for (const entry of await readSortedNames(cacheDir)) {
    try {
      const info = await stat(path.join(cacheDir, entry));
      newest = Math.max(newest, info.mtimeMs);
    } catch {
      // Ignore vanished cache file.
    }
  }
  return newest;
}

export async function sweepWorktreeTurboCachesHelper(options: {
  readonly homeDir: string;
  readonly liveness: LivenessSnapshot;
  readonly nowMs: number;
  readonly isHeld: (targetPath: string) => boolean;
  readonly onInspected: () => void;
  readonly onCandidate: (candidate: TendCandidate) => Promise<void>;
}): Promise<void> {
  const worktreesRoot = path.join(options.homeDir, ".herdr", "worktrees");
  for (const repoName of await readSortedNames(worktreesRoot)) {
    const repoDir = path.join(worktreesRoot, repoName);
    for (const wtName of await readSortedNames(repoDir)) {
      const wtDir = path.join(repoDir, wtName);
      const cacheDir = path.join(wtDir, ".turbo", "cache");
      const lastTouchMs = await latestTurboCacheTouchMs(cacheDir);
      if (lastTouchMs === null) {
        continue;
      }
      options.onInspected();
      const ageMs = Math.max(0, options.nowMs - lastTouchMs);
      if (ageMs <= WORKTREE_TURBO_CACHE_MIN_AGE_MS) {
        continue;
      }
      const canonicalWt = await canonicalizeExistingPath(
        wtDir,
        options.liveness.platform,
      );
      if (options.isHeld(canonicalWt)) {
        continue;
      }
      await options.onCandidate({
        id: `turbo-cache:${cacheDir}`,
        surface: "artifacts",
        kind: "turbo-cache",
        target: cacheDir,
        reason: `stale worktree .turbo/cache idle > 48h (${formatDurationCompact(ageMs)})`,
        ageSeconds: Math.floor(ageMs / 1000),
      });
    }
  }
}
