import { mergeCommandEnvironment } from "#activities/command-runner.ts";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import { writeGitAskpass } from "#activities/scout/scout-season-refresh-git.ts";

const TRANSIENT_GIT_MERGE_TREE_PATTERNS: readonly RegExp[] = [
  /Could not resolve host/i,
  /unable to access/i,
  /could not fetch .* from promisor remote/i,
  /Failed to connect/i,
  /Connection timed out/i,
  /Connection reset by peer/i,
  /RPC failed/i,
  /The requested URL returned error: 5/i,
];

export function isTransientGitMergeTreeFailure(
  exitCode: number,
  stderr: string,
): boolean {
  if (exitCode !== 128) {
    return false;
  }
  return TRANSIENT_GIT_MERGE_TREE_PATTERNS.some((pattern) =>
    pattern.test(stderr),
  );
}

/**
 * Parse the stdout of `git merge-tree --write-tree --merge-base=... main pr`
 * into the unique set of conflicted paths. Conflict stage lines have the
 * shape `<mode> <oid> [123]\t<path>` (stages 1/2/3 = base/ours/theirs); the
 * leading tree OID and trailing `Auto-merging` / `CONFLICT (content):` lines
 * are ignored.
 */
export function parseConflictPaths(stdout: string): string[] {
  const set = new Set<string>();
  for (const line of stdout.split("\n")) {
    const match = /^[0-7]+ [0-9a-f]+ [123]\t(.+)$/.exec(line);
    if (match?.[1] !== undefined) {
      set.add(match[1]);
    }
  }
  return [...set].toSorted();
}

export async function defaultPrepareWorkDir(input: {
  token: string;
  owner: string;
  repo: string;
  prNumbers: number[];
}): Promise<{
  workDir: string;
  gitEnv: Record<string, string>;
  cleanup: () => Promise<void>;
}> {
  const id = crypto.randomUUID();
  const workDir = `/tmp/pr-merge-conflict-${id}`;
  const askpassDir = `${workDir}-askpass`;
  await runCommand(["mkdir", "-p", askpassDir], { cwd: "/tmp" });
  const askpass = await writeGitAskpass(askpassDir);
  const gitEnv: Record<string, string> = {
    GH_TOKEN: input.token,
    GIT_ASKPASS: askpass,
    GIT_TERMINAL_PROMPT: "0",
  };
  const cloneUrl = `https://github.com/${input.owner}/${input.repo}.git`;
  // Wrap the clone + fetch in try/catch so a failure cleans up `askpassDir`
  // (and any partially-cloned `workDir`) instead of leaking them into /tmp
  // for the lifetime of the pod. On success the returned `cleanup` closure
  // covers both dirs; on failure the caller never sees a closure, so we have
  // to do the cleanup here before re-throwing.
  try {
    await runCommand(
      [
        "git",
        "clone",
        "--filter=blob:none",
        "--no-checkout",
        "--bare",
        cloneUrl,
        workDir,
      ],
      { cwd: "/tmp", env: gitEnv, redactOutput: true },
    );
    if (input.prNumbers.length > 0) {
      const refspecs = input.prNumbers.map(
        (n) => `refs/pull/${String(n)}/head:refs/pull/${String(n)}/head`,
      );
      // Refresh main alongside the PR heads — between the clone and the per-PR
      // merge-base/merge-tree calls a few seconds can pass, and we want to
      // compare against the freshest main this activity invocation saw.
      await runCommand(
        [
          "git",
          "fetch",
          "--filter=blob:none",
          "--no-tags",
          "origin",
          "refs/heads/main:refs/heads/main",
          ...refspecs,
        ],
        { cwd: workDir, env: gitEnv, redactOutput: true },
      );
    }
  } catch (error) {
    await Bun.$`rm -rf ${workDir} ${askpassDir}`.quiet();
    throw error;
  }
  return {
    workDir,
    gitEnv,
    cleanup: async () => {
      await Bun.$`rm -rf ${workDir} ${askpassDir}`.quiet();
    },
  };
}

export class PrHeadMovedError extends Error {
  readonly prNumber: number;
  readonly expectedHeadSha: string;
  readonly fetchedHeadSha: string;

  constructor(
    prNumber: number,
    expectedHeadSha: string,
    fetchedHeadSha: string,
  ) {
    super(
      `PR #${String(prNumber)} head moved before merge-conflict check (expected ${expectedHeadSha}, fetched ${fetchedHeadSha})`,
    );
    this.name = "PrHeadMovedError";
    this.prNumber = prNumber;
    this.expectedHeadSha = expectedHeadSha;
    this.fetchedHeadSha = fetchedHeadSha;
  }
}

export async function defaultRunMergeBase(
  workDir: string,
  prNumber: number,
  expectedHeadSha: string,
): Promise<string> {
  const prHead = `refs/pull/${String(prNumber)}/head`;
  const fetchedHeadSha = await runCommand(
    ["git", "rev-parse", "--verify", prHead],
    { cwd: workDir },
  );
  if (fetchedHeadSha !== expectedHeadSha) {
    throw new PrHeadMovedError(prNumber, expectedHeadSha, fetchedHeadSha);
  }
  return runCommand(["git", "merge-base", "refs/heads/main", prHead], {
    cwd: workDir,
  });
}

export async function defaultRunMergeTree(
  workDir: string,
  mergeBase: string,
  prNumber: number,
  env?: Record<string, string>,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  // Cannot use runCommand here — git merge-tree exits 1 on conflict, which is
  // a legitimate answer rather than an error condition.
  const proc = Bun.spawn(
    [
      "git",
      "merge-tree",
      "--write-tree",
      `--merge-base=${mergeBase}`,
      "refs/heads/main",
      `refs/pull/${String(prNumber)}/head`,
    ],
    {
      cwd: workDir,
      ...(env === undefined
        ? {}
        : { env: mergeCommandEnvironment(Bun.env, env) }),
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
  return { exitCode, stdout, stderr };
}

const MERGE_TREE_RETRY_DELAYS_MS = [1000, 3000] as const;

export type PrepareWorkDirFn = (input: {
  token: string;
  owner: string;
  repo: string;
  prNumbers: number[];
}) => Promise<{
  workDir: string;
  gitEnv?: Record<string, string>;
  cleanup: () => Promise<void>;
}>;

export type MergeBaseRunner = (
  workDir: string,
  prNumber: number,
  expectedHeadSha: string,
) => Promise<string>;

export type MergeTreeRunner = (
  workDir: string,
  mergeBase: string,
  prNumber: number,
  env?: Record<string, string>,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

export async function runMergeTreeWithRetry(args: {
  runMergeTree: MergeTreeRunner;
  workDir: string;
  mergeBase: string;
  prNumber: number;
  gitEnv: Record<string, string> | undefined;
  sleep?: (ms: number) => Promise<void>;
  onRetry: (info: {
    attempt: number;
    maxAttempts: number;
    delayMs: number;
    exitCode: number;
    stderr: string;
  }) => void;
}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const sleep = args.sleep ?? ((ms: number) => Bun.sleep(ms));
  let attempt = 0;
  for (;;) {
    const result = await args.runMergeTree(
      args.workDir,
      args.mergeBase,
      args.prNumber,
      args.gitEnv,
    );
    const delayMs = MERGE_TREE_RETRY_DELAYS_MS[attempt];
    if (
      delayMs !== undefined &&
      isTransientGitMergeTreeFailure(result.exitCode, result.stderr)
    ) {
      attempt += 1;
      args.onRetry({
        attempt,
        maxAttempts: MERGE_TREE_RETRY_DELAYS_MS.length + 1,
        delayMs,
        exitCode: result.exitCode,
        stderr: result.stderr.trim(),
      });
      await sleep(delayMs);
      continue;
    }
    return result;
  }
}
