import os from "node:os";
import path from "node:path";

export const MAIN_REPO_SYNC_INTERVAL_MS = 30 * 60_000;
const GIT_TIMEOUT_MS = 30_000;

export type GitRunResult = {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type GitRunner = (
  cwd: string,
  args: readonly string[],
) => Promise<GitRunResult>;

export type MainRepoSyncStatus =
  | "updated"
  | "up-to-date"
  | "skipped"
  | "throttled"
  | "error";

export type MainRepoSyncResult = {
  readonly status: MainRepoSyncStatus;
  readonly detail?: string;
  readonly lastSyncedAt: string | undefined;
};

async function defaultRunGit(
  cwd: string,
  args: readonly string[],
): Promise<GitRunResult> {
  try {
    const child = Bun.spawn(
      ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
      {
        cwd,
        env: { ...Bun.env, GIT_TERMINAL_PROMPT: "0" },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
      },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  } catch (error: unknown) {
    return {
      code: 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

export function defaultMainRepoDir(homeDir = os.homedir()): string {
  return path.join(homeDir, "git", "monorepo");
}

async function checkCleanMainCheckout(
  repoDir: string,
  runGit: GitRunner,
): Promise<string | null> {
  const branchRes = await runGit(repoDir, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]);
  if (branchRes.code !== 0 || branchRes.stdout.trim() !== "main") {
    return `HEAD is not main (${branchRes.stdout.trim() || "detached/missing"})`;
  }
  const statusRes = await runGit(repoDir, ["status", "--porcelain"]);
  if (statusRes.code !== 0 || statusRes.stdout.trim() !== "") {
    return "working tree is dirty";
  }
  return null;
}

async function fastForwardMain(
  repoDir: string,
  runGit: GitRunner,
  nowIso: string,
): Promise<MainRepoSyncResult> {
  const [headRes, originRes] = await Promise.all([
    runGit(repoDir, ["rev-parse", "HEAD"]),
    runGit(repoDir, ["rev-parse", "refs/remotes/origin/main"]),
  ]);
  const headSha = headRes.stdout.trim();
  const originSha = originRes.stdout.trim();
  if (
    headSha === "" ||
    originSha === "" ||
    headRes.code !== 0 ||
    originRes.code !== 0
  ) {
    return {
      status: "error",
      detail: "could not resolve HEAD or origin/main",
      lastSyncedAt: nowIso,
    };
  }
  if (headSha === originSha) {
    return { status: "up-to-date", lastSyncedAt: nowIso };
  }

  const ancestorRes = await runGit(repoDir, [
    "merge-base",
    "--is-ancestor",
    "HEAD",
    "refs/remotes/origin/main",
  ]);
  if (ancestorRes.code !== 0) {
    return {
      status: "skipped",
      detail: "local main has diverged or is ahead of origin/main",
      lastSyncedAt: nowIso,
    };
  }

  const mergeRes = await runGit(repoDir, [
    "merge",
    "--ff-only",
    "refs/remotes/origin/main",
  ]);
  if (mergeRes.code !== 0) {
    return {
      status: "error",
      detail:
        mergeRes.stderr.trim().split("\n")[0] ?? "git merge --ff-only failed",
      lastSyncedAt: nowIso,
    };
  }
  return {
    status: "updated",
    detail: `${headSha.slice(0, 8)}..${originSha.slice(0, 8)}`,
    lastSyncedAt: nowIso,
  };
}

/**
 * Safely fast-forwards the primary `~/git/monorepo` checkout to `origin/main`
 * at most once every `intervalMs` (default 30m). Never modifies a checkout that
 * is dirty, on a feature branch, or diverged from `origin/main`.
 */
export async function syncMainRepoIfDue(params: {
  readonly repoDir?: string | undefined;
  readonly lastSyncedAt?: string | undefined;
  readonly now: Date;
  readonly intervalMs?: number | undefined;
  readonly runGit?: GitRunner | undefined;
}): Promise<MainRepoSyncResult> {
  const intervalMs = params.intervalMs ?? MAIN_REPO_SYNC_INTERVAL_MS;
  const nowIso = params.now.toISOString();
  if (params.lastSyncedAt !== undefined) {
    const prevMs = Date.parse(params.lastSyncedAt);
    if (Number.isFinite(prevMs) && params.now.getTime() - prevMs < intervalMs) {
      return { status: "throttled", lastSyncedAt: params.lastSyncedAt };
    }
  }

  const repoDir = params.repoDir ?? defaultMainRepoDir();
  const runGit = params.runGit ?? defaultRunGit;
  const skipReason = await checkCleanMainCheckout(repoDir, runGit);
  if (skipReason !== null) {
    return { status: "skipped", detail: skipReason, lastSyncedAt: nowIso };
  }

  const fetchRes = await runGit(repoDir, [
    "fetch",
    "--no-tags",
    "origin",
    "main",
  ]);
  if (fetchRes.code !== 0) {
    return {
      status: "error",
      detail: fetchRes.stderr.trim().split("\n")[0] ?? "git fetch failed",
      lastSyncedAt: nowIso,
    };
  }

  const postFetchSkip = await checkCleanMainCheckout(repoDir, runGit);
  if (postFetchSkip !== null) {
    return { status: "skipped", detail: postFetchSkip, lastSyncedAt: nowIso };
  }

  return fastForwardMain(repoDir, runGit, nowIso);
}
