import { setTimeout as pause } from "node:timers/promises";
import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { pullRequestTarget } from "#lib/pull-request-target.ts";
import { captureActivityException } from "#observability/activity-errors.ts";
import {
  createGitHubAppInstallationToken,
  type GitHubAppTokenResult,
} from "#lib/github-app-token.ts";
import {
  prMergeConflictCheckDurationSeconds,
  prMergeConflictCheckTotal,
} from "#observability/metrics.ts";
import type { HttpTarget } from "#activities/ops/agents/delivery-sync-http.ts";
import { resolveAgentsTargetFromEnv } from "#activities/ops/agents/owner-wakeups-enqueue.ts";
import { temporalOwnerWakeupEnabled } from "#config/owner-wakeups.ts";
import type { CheckPrMergeConflictsInput } from "#shared/schemas.ts";
import {
  defaultCreateClient,
  type ConflictCheckClient,
} from "./merge-conflicts/client.ts";
import { publishPrConflictStatus } from "./merge-conflicts/status.ts";
import {
  PrHeadMovedError,
  defaultPrepareWorkDir,
  defaultRunMergeBase,
  defaultRunMergeTree,
  parseConflictPaths as parseConflictPathsImpl,
  runMergeTreeWithRetry,
  type MergeBaseRunner,
  type MergeTreeRunner,
  type PrepareWorkDirFn,
} from "./check-pr-merge-conflicts-git.ts";

/**
 * Re-exposed for test use; the underlying parser lives in
 * `./check-pr-merge-conflicts-git.ts`.
 */
export function parseConflictPaths(stdout: string): string[] {
  return parseConflictPathsImpl(stdout);
}

const COMPONENT = "pr-merge-conflict-check";
const CONCURRENCY_LIMIT = 5;
const HEARTBEAT_INTERVAL_MS = 10_000;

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
  prepareWorkDir?: PrepareWorkDirFn;
  runMergeBase?: MergeBaseRunner;
  runMergeTree?: MergeTreeRunner;
  sleep?: (ms: number) => Promise<void>;
  targetUrl?: string;
  agentsTarget?: HttpTarget | null;
  ownerWakeupEnabled?: boolean;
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
  gitEnv: Record<string, string> | undefined;
  client: ConflictCheckClient;
  owner: string;
  repo: string;
  runMergeBase: MergeBaseRunner;
  runMergeTree: MergeTreeRunner;
  sleep: ((ms: number) => Promise<void>) | undefined;
  targetUrl: string | undefined;
  trigger: "main" | "pr";
  mainSha: string | undefined;
  agentsTarget: HttpTarget | null;
  ownerWakeupEnabled: boolean;
};

async function processPr(args: ProcessPrArgs): Promise<CheckResult> {
  const { pr, workDir, gitEnv, trigger } = args;
  try {
    const mergeBase = await args.runMergeBase(workDir, pr.number, pr.headSha);
    const result = await runMergeTreeWithRetry({
      runMergeTree: args.runMergeTree,
      workDir,
      mergeBase,
      prNumber: pr.number,
      gitEnv,
      ...(args.sleep === undefined ? {} : { sleep: args.sleep }),
      onRetry: (info) => {
        jsonLog(
          "warning",
          "git merge-tree failed with transient error; retrying",
          { prNumber: pr.number, ...info },
        );
      },
    });
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      throw new Error(
        `git merge-tree exited ${String(result.exitCode)} for PR #${String(pr.number)}: ${result.stderr}`,
      );
    }
    const hasConflict = result.exitCode === 1;
    const conflictPaths = hasConflict
      ? parseConflictPathsImpl(result.stdout)
      : [];
    await publishPrConflictStatus({
      prNumber: pr.number,
      headSha: pr.headSha,
      client: args.client,
      owner: args.owner,
      repo: args.repo,
      trigger,
      targetUrl: args.targetUrl,
      mainSha: args.mainSha,
      mergeBase,
      hasConflict,
      conflictPaths,
      agentsTarget: args.agentsTarget,
      ownerWakeupEnabled: args.ownerWakeupEnabled,
      onLog: jsonLog,
    });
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
    captureActivityException(error);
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

const STACK_REGISTRATION_RETRY_DELAYS_MS = [1500, 2500] as const;

async function retryStackRegistration(
  input: Extract<CheckPrMergeConflictsInput, { kind: "single-pr" }>,
  getPr: NonNullable<ConflictCheckClient["getPr"]>,
  sleep: (ms: number) => Promise<void>,
): Promise<PrToCheck | null> {
  for (const delayMs of STACK_REGISTRATION_RETRY_DELAYS_MS) {
    await sleep(delayMs);
    const live = await getPr({
      owner: input.owner,
      repo: input.repo,
      prNumber: input.prNumber,
    });
    if (pullRequestTarget(live) === "main") {
      return {
        number: input.prNumber,
        headSha: input.headSha,
        headRef: live.head.ref,
        baseRef: "main",
      };
    }
  }
  return null;
}

async function enumeratePrs(
  input: CheckPrMergeConflictsInput,
  client: ConflictCheckClient,
  sleep: (ms: number) => Promise<void>,
): Promise<PrToCheck[] | { skipped: true; reason: string }> {
  if (input.kind === "all-prs") {
    const refs = await client.listOpenPrs({
      owner: input.owner,
      repo: input.repo,
    });
    // GitHub's base filter matches the immediate parent only. The webhook
    // and the whole-repository sweep must check the same PR heads vs main.
    return refs
      .filter((pr) => pullRequestTarget(pr) === "main")
      .map((pr) => ({
        number: pr.number,
        headSha: pr.head.sha,
        headRef: pr.head.ref,
        baseRef: "main",
      }));
  }
  if (input.baseRef !== "main") {
    // git-spice pushes branch refs 1-2s before GitHub registers pull.stack
    // (AI-2013). Re-read the PR briefly before skipping a non-main base.
    const registered =
      client.getPr === undefined
        ? null
        : await retryStackRegistration(input, client.getPr, sleep);
    return registered === null
      ? { skipped: true, reason: "base-not-main" }
      : [registered];
  }
  return [
    {
      number: input.prNumber,
      headSha: input.headSha,
      headRef: "",
      baseRef: input.baseRef,
    },
  ];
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

  const enumerated = await enumeratePrs(
    input,
    client,
    deps.sleep ?? ((ms) => pause(ms)),
  );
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
  const agentsTarget =
    deps.agentsTarget === undefined
      ? resolveAgentsTargetFromEnv()
      : deps.agentsTarget;
  const ownerWakeupEnabled =
    deps.ownerWakeupEnabled ?? (await temporalOwnerWakeupEnabled());
  const mainSha = input.kind === "all-prs" ? input.mainSha : undefined;

  const { workDir, gitEnv, cleanup } = await prepare({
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
        gitEnv,
        client,
        owner: input.owner,
        repo: input.repo,
        runMergeBase,
        runMergeTree,
        sleep: deps.sleep,
        targetUrl: deps.targetUrl,
        trigger,
        mainSha,
        agentsTarget,
        ownerWakeupEnabled,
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
    const heartbeat = () => {
      Context.current().heartbeat({
        phase: "runCheckPrMergeConflicts",
        elapsedMs: Date.now() - start,
      });
    };
    return await withActivityHeartbeat(
      { intervalMs: HEARTBEAT_INTERVAL_MS, heartbeat },
      () => runCheckPrMergeConflictsImpl(input, {}),
    );
  },
};
