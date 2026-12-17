/**
 * Local git-diff staleness detection for verified security points.
 *
 * Groups verified points by their `verifiedCommit`, runs `git diff --name-only`
 * once per unique commit SHA against `HEAD`, and identifies points whose
 * normalized `filePath` was touched since verification.
 */
import path from "node:path";
import type {
  PointStatus,
  SecurityLane,
} from "@shepherdjerred/security/contract";

const SAFE_COMMIT_PATTERN = /^[0-9a-f]{4,64}$/iu;

/**
 * Normalize a repository-relative file path identically to
 * `@shepherdjerred/security` (`/` separators, no leading `./` or `/`).
 */
export function normalizeFilePath(filePath: string): string {
  return filePath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/u, "")
    .replaceAll(/\/+/gu, "/");
}

export type StalePointCandidate = {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly submoduleSlug: string;
  readonly lane: SecurityLane;
  readonly filePath: string;
  readonly status: PointStatus;
  readonly verifiedCommit: string | null;
};

export type GitDiffResult =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export type GitDiffRunner = (
  commit: string,
  repoRoot: string,
) => Promise<GitDiffResult>;

/**
 * Run `git diff --name-only -z <commit>..HEAD --` in `repoRoot` using a safe
 * argument array (never shell interpolation). Unreachable or invalid commits
 * return `{ ok: false, reason }` rather than throwing.
 */
export async function bunGitDiffRunner(
  commit: string,
  repoRoot: string,
): Promise<GitDiffResult> {
  const trimmed = commit.trim();
  if (!SAFE_COMMIT_PATTERN.test(trimmed)) {
    return {
      ok: false,
      reason: `Refusing non-hex commit reference: ${trimmed}`,
    };
  }
  try {
    const proc = Bun.spawn(
      [
        "git",
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        `${trimmed}..HEAD`,
        "--",
      ],
      {
        cwd: repoRoot,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      return {
        ok: false,
        reason:
          stderr.trim() || `git diff exited with code ${String(exitCode)}`,
      };
    }
    const files = stdout
      .split("\0")
      .map((entry) => normalizeFilePath(entry))
      .filter((entry) => entry !== "");
    return { ok: true, files };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Resolve the git repository root for staleness checks. When `explicitDir` is
 * omitted, asks `git rev-parse --show-toplevel` from `cwd` and falls back to
 * `cwd` if git is unavailable.
 */
export async function resolveGitRepoRoot(
  explicitDir?: string,
  cwd: string = process.cwd(),
): Promise<string> {
  if (explicitDir !== undefined && explicitDir.trim() !== "") {
    return path.resolve(explicitDir);
  }
  try {
    const proc = Bun.spawn(["git", "rev-parse", "--show-toplevel"], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    if (exitCode === 0 && stdout.trim() !== "") {
      return stdout.trim();
    }
  } catch {
    // Fall back to cwd below; gitDiff will report any repo issue.
  }
  return path.resolve(cwd);
}

export type FindStalePointsResult<T extends StalePointCandidate> = {
  readonly stalePoints: T[];
  readonly changedFilesByCommit: Record<string, string[]>;
  readonly unknownCommits: string[];
};

function groupVerifiedByCommit<T extends StalePointCandidate>(
  points: readonly T[],
): Map<string, T[]> {
  const byCommit = new Map<string, T[]>();
  for (const point of points) {
    if (point.status !== "verified") continue;
    const commit = point.verifiedCommit?.trim();
    if (commit === undefined || commit === "") continue;
    const group = byCommit.get(commit);
    if (group === undefined) {
      byCommit.set(commit, [point]);
    } else {
      group.push(point);
    }
  }
  return byCommit;
}

function normalizeFileSet(files: readonly string[]): Set<string> {
  const normalizedSet = new Set<string>();
  for (const file of files) {
    const normalized = normalizeFilePath(file);
    if (normalized !== "") normalizedSet.add(normalized);
  }
  return normalizedSet;
}

/**
 * Identify verified security points whose files changed between each point's
 * `verifiedCommit` and local `HEAD`.
 */
export async function findStalePoints<T extends StalePointCandidate>(
  points: readonly T[],
  repoRoot: string,
  gitDiff: GitDiffRunner = bunGitDiffRunner,
): Promise<FindStalePointsResult<T>> {
  const byCommit = groupVerifiedByCommit(points);
  const stalePoints: T[] = [];
  const changedFilesByCommit: Record<string, string[]> = {};
  const unknownCommits: string[] = [];

  for (const [commit, group] of byCommit) {
    const diff = await gitDiff(commit, repoRoot);
    if (!diff.ok) {
      unknownCommits.push(commit);
      continue;
    }
    const normalizedSet = normalizeFileSet(diff.files);
    changedFilesByCommit[commit] = [...normalizedSet];
    for (const point of group) {
      if (normalizedSet.has(normalizeFilePath(point.filePath))) {
        stalePoints.push(point);
      }
    }
  }

  return { stalePoints, changedFilesByCommit, unknownCommits };
}
