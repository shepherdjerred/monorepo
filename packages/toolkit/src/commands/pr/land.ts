import { z } from "zod";
import { GitHubRateLimitError } from "@shepherdjerred/code-review/github-request";
import { GitHubClient, resolvePrNumber } from "#lib/ci/github.ts";
import { githubToken } from "#lib/ci/process.ts";
import { loadWoodpeckerConfig } from "#lib/woodpecker/ci.ts";
import { CiObserver } from "#lib/ci/observer.ts";
import {
  EXIT_CODES,
  type MainPolicy,
  type Snapshot,
  type Verdict,
} from "#lib/ci/readiness.ts";
import { timeoutResult, type WaitResult } from "#lib/ci/wait/wait.ts";
import {
  formatResult,
  reportCommandError,
  resultReport,
} from "#lib/ci/output.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import {
  defaultStaleBaseEvaluator,
  gateSnapshotStaleBase,
  type StaleBaseEvaluator,
} from "#lib/ci/stale-base/receipts.ts";
import { waitForPr, withCancellation } from "#commands/ci.ts";
import { recordPrOwnershipForTarget } from "#lib/agent/pr-link.ts";
import {
  createLiveGitSpiceHooks,
  spawnGitSpiceMergeProcess,
  type MergePreparation,
  type MergeTarget,
} from "./land-git-spice.ts";
import {
  authorizeRedMainMerge,
  defaultCheckRedMainAuthorization,
  defaultWaitForMainIncident,
  handleRedMainWait,
  resolveRedMainPolicy,
  type CheckRedMainAuthorization,
  type ResolvedRedMainPolicy,
  type WaitForMainIncident,
} from "./land-incidents.ts";
import {
  canRetryTransportFailure,
  failedOutcome,
  landed,
  mergedOutcome,
  normalizeMergeResult,
  pauseBeforeRetry,
  pauseForQuota,
  type Attempt,
  type LandOutcome,
  type MergeResult,
  type PauseForQuota,
  type RetryState,
} from "./land-quota.ts";

export const MERGE_GRAPHQL_RESERVE = 200;

export async function mergeQuota(
  github: GitHubClient,
  signal: AbortSignal,
  fresh: boolean,
): Promise<number | null> {
  try {
    const bucket = await github.graphqlBudget(signal, fresh ? 0 : 30_000);
    return bucket.remaining < MERGE_GRAPHQL_RESERVE ? bucket.resetAt : null;
  } catch (error) {
    if (error instanceof GitHubRateLimitError) return error.resumeAt;
    throw error;
  }
}

export type LandOptions = {
  json: boolean;
  head?: string | undefined;
  timeoutMs?: number | undefined;
  allowRedMain: boolean;
  allowStaleBase?: boolean | undefined;
  incident?: string | undefined;
  forceAllowRedMain?: boolean | undefined;
  reason?: string | undefined;
};
export type MergeBranch = (
  branch: string,
  signal: AbortSignal,
) => Promise<MergeResult>;

export function gitSpiceMergeArgs(branch: string): string[] {
  return [
    "branch",
    "merge",
    "--method",
    "squash",
    "--ready-timeout",
    "0",
    "--no-prompt",
    "--branch",
    branch,
  ];
}
export function createGitSpiceMerge(
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
): MergeBranch {
  return (branch, signal) =>
    spawnGitSpiceMergeProcess({
      args: gitSpiceMergeArgs(branch),
      signal,
      environment,
    });
}

const HeadSchema = z.object({
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }).optional(),
});

export type LandDependencies = {
  wait: typeof waitForPr;
  merge: MergeBranch;
  preflight?: ((signal: AbortSignal) => Promise<void>) | undefined;
  prepareMerge?:
    | ((target: MergeTarget, signal: AbortSignal) => Promise<MergePreparation>)
    | undefined;
  quota?: (signal: AbortSignal, fresh: boolean) => Promise<number | null>;
  pause?: PauseForQuota;
  staleBase?: StaleBaseEvaluator | undefined;
  waitForMainIncident?: WaitForMainIncident | undefined;
  checkRedMainAuthorization?: CheckRedMainAuthorization | undefined;
  claimPr?: ((number: number) => Promise<void>) | undefined;
  stateDir?: string | undefined;
  secrets?: readonly string[] | undefined;
};

export type LandRequest = {
  number: number;
  observer: CiObserver;
  signal: AbortSignal;
};

type LandContext = {
  number: number;
  observer: CiObserver;
  signal: AbortSignal;
  dependencies: LandDependencies;
  quota: NonNullable<LandDependencies["quota"]>;
  staleBase: NonNullable<LandDependencies["staleBase"]>;
  checkRedMainAuthorization: CheckRedMainAuthorization;
  redMainPolicy: ResolvedRedMainPolicy;
  allowStaleBase: boolean;
  deadline: number | null;
  started: number;
};

function blockedAttempt(result: WaitResult, verdict: Verdict): Attempt {
  return { done: { result: landed(result, verdict), mergeCommitSha: null } };
}

async function evaluatePreMergeBlocker(
  context: LandContext,
  result: WaitResult,
  ready: Snapshot,
  current: z.infer<typeof HeadSchema>,
): Promise<Attempt | null> {
  const { number, signal, started, dependencies } = context;
  if (current.head.sha !== ready.pr.head.sha) {
    const reason = `PR head changed from ${ready.pr.head.sha} to ${current.head.sha} before merging`;
    return blockedAttempt(result, {
      outcome: "head_changed",
      reasons: [reason],
      commands: [`toolkit pr land ${String(number)}`],
    });
  }
  const redMainCheck = await authorizeRedMainMerge({
    prNumber: number,
    policy: context.redMainPolicy,
    ready,
    check: context.checkRedMainAuthorization,
    signal,
  });
  if (redMainCheck.blocker !== null) {
    return blockedAttempt(result, redMainCheck.blocker);
  }
  const staleVerdict = await gateSnapshotStaleBase({
    pr: number,
    ready,
    evaluate: context.staleBase,
    allowStaleBase: context.allowStaleBase,
    signal,
    receiptContext: redMainCheck.receiptContext,
    secrets: dependencies.secrets,
    stateDir: dependencies.stateDir,
  });
  if (staleVerdict !== null) return blockedAttempt(result, staleVerdict);
  const before = await context.quota(signal, false);
  if (before !== null) {
    return {
      retryAt: before,
      kind: "budget",
      otherwise: {
        result: timeoutResult(ready, started),
        mergeCommitSha: null,
      },
    };
  }
  if (dependencies.prepareMerge !== undefined) {
    const target: MergeTarget = {
      number,
      branch: current.head.ref,
      headSha: ready.pr.head.sha,
      baseRef: current.base?.ref ?? ready.pr.base.ref,
    };
    const preparation = await dependencies.prepareMerge(target, signal);
    if (!preparation.ok) {
      return blockedAttempt(result, {
        outcome: "merge_failed",
        reasons: preparation.reasons,
        commands: preparation.commands,
      });
    }
  }
  return null;
}

/** Merge a PR proven ready, unless its head moved, its base is stale, or the bucket is too low. */
async function attemptMerge(
  context: LandContext,
  result: WaitResult,
  ready: Snapshot,
  retryState: RetryState,
): Promise<Attempt> {
  const { number, observer, signal } = context;
  const current = await observer.github.read(
    `/repos/${observer.github.repo}/pulls/${String(number)}`,
    HeadSchema,
    signal,
  );
  const preMerge = await evaluatePreMergeBlocker(
    context,
    result,
    ready,
    current,
  );
  if (preMerge !== null) return preMerge;
  console.error(
    `PR #${String(number)} is ready; merging ${current.head.ref} with git-spice.`,
  );
  const { code, stderr } = normalizeMergeResult(
    await context.dependencies.merge(current.head.ref, signal),
  );
  signal.throwIfAborted();
  const after = await observer.github.pr(number, signal);
  if (after.merged) {
    return {
      done: mergedOutcome(number, result, after.merge_commit_sha, code),
    };
  }
  const failed = failedOutcome(number, result, code, stderr);
  if (
    canRetryTransportFailure({
      code,
      stderr,
      after,
      expectedHeadSha: ready.pr.head.sha,
      transportRetries: retryState.transportRetries,
    })
  ) {
    const attemptNumber = retryState.transportRetries + 1;
    const retryDelayMs =
      Bun.env.NODE_ENV === "test" ? 5 : 1000 * 2 ** (attemptNumber - 1);
    return {
      kind: "transport",
      retryDelayMs,
      attemptNumber,
      otherwise: failed,
    };
  }
  const refused = retryState.quotaRetried
    ? null
    : await context.quota(signal, true);
  return refused === null
    ? { done: failed }
    : { retryAt: refused, kind: "refused", otherwise: failed };
}

function buildLandContext(
  { number, observer, signal }: LandRequest,
  options: LandOptions,
  dependencies: LandDependencies,
): LandContext {
  const started = Date.now();
  return {
    number,
    observer,
    signal,
    dependencies,
    quota:
      dependencies.quota ??
      ((read, fresh) => mergeQuota(observer.github, read, fresh)),
    staleBase:
      dependencies.staleBase ??
      defaultStaleBaseEvaluator(observer.github, number),
    checkRedMainAuthorization:
      dependencies.checkRedMainAuthorization ??
      defaultCheckRedMainAuthorization,
    redMainPolicy: resolveRedMainPolicy(options),
    allowStaleBase: options.allowStaleBase === true,
    deadline:
      options.timeoutMs === undefined ? null : started + options.timeoutMs,
    started,
  };
}

function remainingTimeoutMs(deadline: number | null): number | undefined {
  return deadline === null ? undefined : Math.max(0, deadline - Date.now());
}

function shouldWaitForMainIncident(
  context: LandContext,
  result: WaitResult,
): boolean {
  return (
    result.snapshot !== null &&
    !context.redMainPolicy.allowRedMain &&
    result.verdict.outcome === "main_red"
  );
}

export async function landPr(
  request: LandRequest,
  options: LandOptions,
  dependencies: LandDependencies,
): Promise<LandOutcome> {
  const context = buildLandContext(request, options, dependencies);
  const pause = dependencies.pause ?? pauseForQuota;
  const defaultMainPolicy: MainPolicy = context.redMainPolicy.allowRedMain
    ? "ignore"
    : "report";
  let mainPolicy: MainPolicy = defaultMainPolicy;
  const retryState: RetryState = { quotaRetried: false, transportRetries: 0 };
  await dependencies.claimPr?.(context.number);
  await dependencies.preflight?.(context.signal);
  let head = options.head;
  for (;;) {
    const result = await dependencies.wait(
      context.number,
      context.observer,
      {
        head,
        timeoutMs: remainingTimeoutMs(context.deadline),
        until: "first-failure",
        mainPolicy,
      },
      context.signal,
    );
    const ready = result.snapshot;
    if (ready !== null && shouldWaitForMainIncident(context, result)) {
      head = ready.pr.head.sha;
      const followUp = await handleRedMainWait({
        prNumber: context.number,
        result,
        ready,
        deadline: context.deadline,
        started: context.started,
        signal: context.signal,
        secrets: dependencies.secrets,
        waitForMainIncident: dependencies.waitForMainIncident,
      });
      if (followUp.action === "stop") {
        return { result: followUp.result, mergeCommitSha: null };
      }
      mainPolicy = followUp.nextMainPolicy;
      continue;
    }
    if (ready === null || result.verdict.outcome !== "ready") {
      return { result, mergeCommitSha: null };
    }
    mainPolicy = defaultMainPolicy;
    head = ready.pr.head.sha;
    const attempt = await attemptMerge(context, result, ready, retryState);
    if ("done" in attempt) return attempt.done;
    if (!(await pauseBeforeRetry(context, attempt, retryState, pause))) {
      return attempt.otherwise;
    }
  }
}

export async function landCommand(
  pr: string | undefined,
  options: LandOptions,
  merge?: MergeBranch,
): Promise<void> {
  const secrets: string[] = [];
  try {
    const number = await resolvePrNumber(pr);
    const [token, config] = await Promise.all([
      githubToken(),
      loadWoodpeckerConfig(),
    ]);
    secrets.push(token, config.token);
    const observer = new CiObserver(GitHubClient.shared(token), config);
    const mergeEnv = { ...Bun.env, GH_TOKEN: token };
    const claimPr = async (n: number) => {
      await recordPrOwnershipForTarget(n, {
        source: "toolkit:pr-land",
        repo: observer.github.repo,
      });
    };
    const hooks =
      merge === undefined
        ? createLiveGitSpiceHooks(number, observer, mergeEnv)
        : {};
    await withCancellation(async (signal) => {
      const { result, mergeCommitSha } = await landPr(
        { number, observer, signal },
        options,
        {
          wait: waitForPr,
          merge: merge ?? createGitSpiceMerge(mergeEnv),
          waitForMainIncident: defaultWaitForMainIncident,
          checkRedMainAuthorization: defaultCheckRedMainAuthorization,
          claimPr,
          secrets,
          ...hooks,
        },
      );
      const report = {
        ...(await resultReport(result, observer, signal)),
        mergeCommitSha,
      };
      const out = options.json
        ? JSON.stringify(report, null, 2)
        : formatResult(report);
      console.log(sanitizeText(out, secrets));
      process.exitCode = EXIT_CODES[result.verdict.outcome];
    });
  } catch (error) {
    reportCommandError(error, secrets, options.json);
  }
}
