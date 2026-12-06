import { Context } from "@temporalio/activity";
import { Octokit } from "octokit";
import * as Sentry from "@sentry/bun";
import {
  createGitHubAppInstallationToken,
  type GitHubAppTokenResult,
} from "#lib/github-app-token.ts";
import {
  prMergeConflictCheckDurationSeconds,
  prMergeConflictCheckTotal,
} from "#observability/metrics.ts";
import type { CheckPrMergeConflictsInput } from "#shared/schemas.ts";
import {
  PrHeadMovedError,
  defaultPrepareWorkDir,
  defaultRunMergeBase,
  defaultRunMergeTree,
  parseConflictPaths as parseConflictPathsImpl,
} from "./check-pr-merge-conflicts-git.ts";

/**
 * Re-exposed for test use; the underlying parser lives in
 * `./check-pr-merge-conflicts-git.ts`.
 */
export function parseConflictPaths(stdout: string): string[] {
  return parseConflictPathsImpl(stdout);
}

const COMPONENT = "pr-merge-conflict-check";
const STATUS_CONTEXT = "ci/merge-conflict";
const STATUSES_PAGE_SIZE = 100;
const CONCURRENCY_LIMIT = 5;
const HEARTBEAT_INTERVAL_MS = 10_000;

export type ConflictCheckPullRef = {
  number: number;
  head: { sha: string; ref: string };
  base: { ref: string };
};

export type CommitStatusState = "success" | "failure" | "pending" | "error";

type CommitStatusRef = {
  owner: string;
  repo: string;
  sha: string;
  context: string;
};

type CommitStatus = {
  state: string;
  description: string | null;
  target_url: string | null;
};

type CommitStatusWrite = CommitStatusRef & {
  state: CommitStatusState;
  description: string;
  target_url?: string;
};

/**
 * Minimal client surface the activity needs. Production wraps `new Octokit()`,
 * tests inject a stub — neither has to grapple with Octokit's full type tree.
 */
export type ConflictCheckClient = {
  listOpenPrs: (params: {
    owner: string;
    repo: string;
    base: string;
  }) => Promise<ConflictCheckPullRef[]>;
  readCommitStatus: (ref: CommitStatusRef) => Promise<CommitStatus | null>;
  createCommitStatus: (params: CommitStatusWrite) => Promise<void>;
};

/**
 * Inject token minting + the client wrapper + the git executor so the unit
 * test can drive a fixture repo without hitting github.com or doing a real
 * clone. `prepareWorkDir` returns the path of the already-fetched bare repo
 * (main + every refs/pull/<N>/head landed); production creates and populates
 * a tempdir, tests return a fixture path built up front.
 */
export type ConflictCheckDeps = {
  createInstallationToken?: () => Promise<GitHubAppTokenResult>;
  createClient?: (token: string) => ConflictCheckClient;
  prepareWorkDir?: (input: {
    token: string;
    owner: string;
    repo: string;
    prNumbers: number[];
  }) => Promise<{ workDir: string; cleanup: () => Promise<void> }>;
  runMergeBase?: (
    workDir: string,
    prNumber: number,
    expectedHeadSha: string,
  ) => Promise<string>;
  runMergeTree?: (
    workDir: string,
    mergeBase: string,
    prNumber: number,
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  targetUrl?: string;
};

type PrToCheck = {
  number: number;
  headSha: string;
  headRef: string;
  baseRef: string;
};

type CheckOutcome = "success" | "failure" | "errored" | "skipped";

type CheckResult = {
  prNumber: number;
  headSha: string;
  outcome: CheckOutcome;
  conflictPaths: string[];
  errorMessage?: string;
};

export type CheckPrMergeConflictsResult = {
  trigger: "main" | "pr";
  prsChecked: number;
  conflicts: number;
  clean: number;
  errored: number;
  skipped: number;
  durationSeconds: number;
};

function jsonLog(
  level: "info" | "warning" | "error",
  message: string,
  fields: Record<string, unknown> = {},
): void {
  console.warn(
    JSON.stringify({ level, msg: message, component: COMPONENT, ...fields }),
  );
}

function triggerLabel(input: CheckPrMergeConflictsInput): "main" | "pr" {
  return input.kind === "all-prs" ? "main" : "pr";
}

function defaultCreateClient(token: string): ConflictCheckClient {
  const octokit = new Octokit({ auth: token });
  return {
    async listOpenPrs(params) {
      const data = await octokit.paginate(octokit.rest.pulls.list, {
        owner: params.owner,
        repo: params.repo,
        state: "open",
        base: params.base,
        per_page: 100,
      });
      return data.map((pr) => ({
        number: pr.number,
        head: { sha: pr.head.sha, ref: pr.head.ref },
        base: { ref: pr.base.ref },
      }));
    },
    async readCommitStatus({ owner, repo, sha, context }) {
      for (let page = 1; ; page += 1) {
        const { data } = await octokit.rest.repos.getCombinedStatusForRef({
          owner,
          repo,
          ref: sha,
          per_page: STATUSES_PAGE_SIZE,
          page,
        });
        const status = data.statuses.find(
          (entry) => entry.context.toLowerCase() === context,
        );
        if (status !== undefined) return status;
        if (page * STATUSES_PAGE_SIZE >= data.total_count) return null;
      }
    },
    async createCommitStatus(params) {
      await octokit.rest.repos.createCommitStatus({
        owner: params.owner,
        repo: params.repo,
        sha: params.sha,
        context: params.context,
        state: params.state,
        description: params.description,
        ...(params.target_url === undefined
          ? {}
          : { target_url: params.target_url }),
      });
    },
  };
}

function statusMatches(
  current: CommitStatus | null,
  desired: CommitStatusWrite,
): boolean {
  return (
    current?.state === desired.state &&
    current.description === desired.description &&
    current.target_url === (desired.target_url ?? null)
  );
}

async function ensureCommitStatus(
  client: ConflictCheckClient,
  desired: CommitStatusWrite,
): Promise<"posted" | "already-current"> {
  if (statusMatches(await client.readCommitStatus(desired), desired)) {
    return "already-current";
  }
  try {
    await client.createCommitStatus(desired);
    return "posted";
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      "status" in error &&
      error.status === 422 &&
      statusMatches(await client.readCommitStatus(desired), desired)
    ) {
      return "already-current";
    }
    throw error;
  }
}

function pickSinglePr(input: CheckPrMergeConflictsInput): PrToCheck | null {
  if (input.kind !== "single-pr") {
    throw new Error("pickSinglePr called for non-single-pr kind");
  }
  if (input.baseRef !== "main") {
    return null;
  }
  return {
    number: input.prNumber,
    headSha: input.headSha,
    headRef: "",
    baseRef: input.baseRef,
  };
}

async function processBatches<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += limit) {
    const batch = items.slice(i, i + limit);
    const batchResults = await Promise.all(batch.map((item) => fn(item)));
    results.push(...batchResults);
  }
  return results;
}

type ProcessPrArgs = {
  pr: PrToCheck;
  workDir: string;
  client: ConflictCheckClient;
  owner: string;
  repo: string;
  runMergeBase: NonNullable<ConflictCheckDeps["runMergeBase"]>;
  runMergeTree: NonNullable<ConflictCheckDeps["runMergeTree"]>;
  targetUrl: string | undefined;
  trigger: "main" | "pr";
};

async function processPr(args: ProcessPrArgs): Promise<CheckResult> {
  const { pr, workDir, client, owner, repo, trigger, targetUrl } = args;
  try {
    const mergeBase = await args.runMergeBase(workDir, pr.number, pr.headSha);
    const result = await args.runMergeTree(workDir, mergeBase, pr.number);
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      throw new Error(
        `git merge-tree exited ${String(result.exitCode)} for PR #${String(pr.number)}: ${result.stderr}`,
      );
    }
    const hasConflict = result.exitCode === 1;
    const conflictPaths = hasConflict
      ? parseConflictPathsImpl(result.stdout)
      : [];
    const state: CommitStatusState = hasConflict ? "failure" : "success";
    const description = hasConflict
      ? `Conflicts with main in ${String(conflictPaths.length)} file(s)`
      : "Clean merge with main";

    const publication = await ensureCommitStatus(client, {
      owner,
      repo,
      sha: pr.headSha,
      context: STATUS_CONTEXT,
      state,
      description: description.slice(0, 140),
      ...(targetUrl === undefined ? {} : { target_url: targetUrl }),
    });
    prMergeConflictCheckTotal.inc({
      trigger,
      result: hasConflict ? "failure" : "success",
    });
    jsonLog(
      "info",
      publication === "posted"
        ? "posted ci/merge-conflict status"
        : "ci/merge-conflict status already current",
      {
        prNumber: pr.number,
        headSha: pr.headSha,
        state,
        conflictPathCount: conflictPaths.length,
      },
    );
    return {
      prNumber: pr.number,
      headSha: pr.headSha,
      outcome: hasConflict ? "failure" : "success",
      conflictPaths,
    };
  } catch (error) {
    if (error instanceof PrHeadMovedError) {
      prMergeConflictCheckTotal.inc({ trigger, result: "skipped" });
      jsonLog(
        "info",
        "PR head moved before merge-conflict check; skipping stale SHA",
        {
          prNumber: pr.number,
          expectedHeadSha: error.expectedHeadSha,
          fetchedHeadSha: error.fetchedHeadSha,
        },
      );
      return {
        prNumber: pr.number,
        headSha: pr.headSha,
        outcome: "skipped",
        conflictPaths: [],
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    Sentry.withScope((scope) => {
      scope.setTag("component", COMPONENT);
      scope.setContext("pr", {
        prNumber: pr.number,
        headSha: pr.headSha,
        owner,
        repo,
      });
      Sentry.captureException(error);
    });
    prMergeConflictCheckTotal.inc({ trigger, result: "errored" });
    jsonLog("warning", "PR merge-conflict check errored", {
      prNumber: pr.number,
      headSha: pr.headSha,
      error: message,
    });
    return {
      prNumber: pr.number,
      headSha: pr.headSha,
      outcome: "errored",
      conflictPaths: [],
      errorMessage: message,
    };
  }
}

function emptyResult(
  trigger: "main" | "pr",
  start: number,
): CheckPrMergeConflictsResult {
  return {
    trigger,
    prsChecked: 0,
    conflicts: 0,
    clean: 0,
    errored: 0,
    skipped: 0,
    durationSeconds: (Date.now() - start) / 1000,
  };
}

async function enumeratePrs(
  input: CheckPrMergeConflictsInput,
  client: ConflictCheckClient,
): Promise<PrToCheck[] | { skipped: true; reason: string }> {
  if (input.kind === "all-prs") {
    const refs = await client.listOpenPrs({
      owner: input.owner,
      repo: input.repo,
      base: "main",
    });
    return refs.map((pr) => ({
      number: pr.number,
      headSha: pr.head.sha,
      headRef: pr.head.ref,
      baseRef: pr.base.ref,
    }));
  }
  const single = pickSinglePr(input);
  return single === null
    ? { skipped: true, reason: "base-not-main" }
    : [single];
}

export async function runCheckPrMergeConflictsImpl(
  input: CheckPrMergeConflictsInput,
  deps: ConflictCheckDeps,
): Promise<CheckPrMergeConflictsResult> {
  const start = Date.now();
  const trigger = triggerLabel(input);

  const tokenResult = await (
    deps.createInstallationToken ?? createGitHubAppInstallationToken
  )();
  const client = (deps.createClient ?? defaultCreateClient)(tokenResult.token);

  const enumerated = await enumeratePrs(input, client);
  if ("skipped" in enumerated) {
    jsonLog("info", "skipping single-pr check: base is not main", {
      prNumber: input.kind === "single-pr" ? input.prNumber : undefined,
      baseRef: input.kind === "single-pr" ? input.baseRef : undefined,
    });
    return emptyResult(trigger, start);
  }
  const prs = enumerated;

  if (prs.length === 0) {
    jsonLog("info", "no open PRs targeting main; nothing to check", {
      kind: input.kind,
    });
    const elapsed = (Date.now() - start) / 1000;
    prMergeConflictCheckDurationSeconds.observe({ trigger }, elapsed);
    return emptyResult(trigger, start);
  }

  const prepare = deps.prepareWorkDir ?? defaultPrepareWorkDir;
  const runMergeBase = deps.runMergeBase ?? defaultRunMergeBase;
  const runMergeTree = deps.runMergeTree ?? defaultRunMergeTree;

  const { workDir, cleanup } = await prepare({
    token: tokenResult.token,
    owner: input.owner,
    repo: input.repo,
    prNumbers: prs.map((pr) => pr.number),
  });

  try {
    const results = await processBatches(prs, CONCURRENCY_LIMIT, (pr) =>
      processPr({
        pr,
        workDir,
        client,
        owner: input.owner,
        repo: input.repo,
        runMergeBase,
        runMergeTree,
        targetUrl: deps.targetUrl,
        trigger,
      }),
    );

    const conflicts = results.filter((r) => r.outcome === "failure").length;
    const clean = results.filter((r) => r.outcome === "success").length;
    const errored = results.filter((r) => r.outcome === "errored").length;
    const skipped = results.filter((r) => r.outcome === "skipped").length;
    const durationSeconds = (Date.now() - start) / 1000;
    prMergeConflictCheckDurationSeconds.observe({ trigger }, durationSeconds);

    jsonLog("info", "runCheckPrMergeConflicts complete", {
      kind: input.kind,
      trigger,
      prsChecked: prs.length,
      conflicts,
      clean,
      errored,
      skipped,
      durationSeconds,
    });

    return {
      trigger,
      prsChecked: prs.length,
      conflicts,
      clean,
      errored,
      skipped,
      durationSeconds,
    };
  } finally {
    await cleanup();
  }
}

export type CheckPrMergeConflictsActivities =
  typeof checkPrMergeConflictsActivities;

export const checkPrMergeConflictsActivities = {
  async runCheckPrMergeConflicts(
    input: CheckPrMergeConflictsInput,
  ): Promise<CheckPrMergeConflictsResult> {
    const start = Date.now();
    const heartbeat = setInterval(() => {
      Context.current().heartbeat({
        phase: "runCheckPrMergeConflicts",
        elapsedMs: Date.now() - start,
      });
    }, HEARTBEAT_INTERVAL_MS);
    try {
      return await runCheckPrMergeConflictsImpl(input, {});
    } finally {
      clearInterval(heartbeat);
    }
  },
};
