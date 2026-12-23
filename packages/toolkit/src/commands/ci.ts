import { GitHubClient, resolvePrNumber } from "#lib/ci/github.ts";
import { githubToken } from "#lib/ci/process.ts";
import { loadWoodpeckerConfig } from "#lib/woodpecker/ci.ts";
import { CiObserver } from "#lib/ci/observer.ts";
import { evaluateReadiness, EXIT_CODES } from "#lib/ci/readiness.ts";
import {
  readThroughQuota,
  timeoutResult,
  waitFor,
  waitForCi,
  type LoopResult,
  type WaitResult,
} from "#lib/ci/wait/wait.ts";
import type { GitHubRateLimitError } from "@shepherdjerred/code-review/github-request";
import { watchEvents } from "#lib/ci/events.ts";
import { ciLoad, formatLoad } from "#lib/ci/load.ts";
import { pipelineDiagnostics } from "#lib/ci/diagnostics.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import {
  assertOnMain,
  getFollowedMainSnapshot,
  getMainRun,
  getMainStatus,
  readMainTip,
  resolveMainHeadSha,
  type MainRunSnapshot,
} from "#lib/ci/main.ts";
import {
  evaluateFollowedMain,
  evaluateMainRun,
  formatMainWait,
  mainWaitReport,
} from "#lib/ci/wait/main.ts";
import { agentWaitHint } from "#lib/ci/wait/agent-hint.ts";
import type { MainPolicy } from "#lib/ci/readiness.ts";
import { pipelineHistory } from "#lib/ci/history.ts";
import { formatLatency, latencyReport } from "#lib/ci/latency.ts";
import { ciMaintenance } from "#lib/ci/maintenance.ts";
import { latencyEvidence } from "#lib/ci/latency-evidence.ts";
import {
  coordinationSummary,
  formatCoordination,
  type CoordinationSummary,
} from "#lib/forum.ts";
import { incidentSuffix, redMainIncident } from "#lib/incidents/main-ci.ts";
import { recordPrOwnershipForTarget } from "#lib/agent/pr-link.ts";
import {
  mainFailure,
  reportCommandError,
  summarizeMain,
  resultReport,
  formatResult,
} from "#lib/ci/output.ts";

export type CiOptions = {
  json: boolean;
  head?: string | undefined;
  timeoutMs?: number | undefined;
  until: "first-failure" | "settled";
  main: boolean;
  /** `wait --main`: follow main's tip until a current tip passes. */
  follow?: boolean | undefined;
  sinceMs?: number | undefined;
  claimPr?: ((prNumber: number, repo: string) => Promise<void>) | undefined;
};

export async function reportResult(
  result: WaitResult,
  observer: CiObserver,
  json: boolean,
  options: { signal?: AbortSignal; coordination?: CoordinationSummary } = {},
): Promise<void> {
  const { signal, coordination } = options;
  const report = await resultReport(result, observer, signal);
  // Advisory: the lookup never throws, so the exit code below is unchanged.
  const incident = await redMainIncident(result.verdict.outcome === "main_red");
  console.log(
    sanitizeText(
      json
        ? JSON.stringify(
            {
              ...report,
              ...(coordination === undefined ? {} : { coordination }),
              ...(incident === undefined ? {} : { incident }),
            },
            null,
            2,
          )
        : `${formatResult(report)}${coordination === undefined ? "" : `\n${formatCoordination(coordination)}`}${incidentSuffix(incident)}`,
      [observer.github.token, observer.woodpecker.token],
    ),
  );
  process.exitCode = EXIT_CODES[result.verdict.outcome];
}

export function reportRateLimit(
  error: GitHubRateLimitError,
  resumeAt: number,
): void {
  console.error(
    `GitHub rate limit reached; resuming at ${new Date(resumeAt).toISOString()}. This does not mean CI failed. ${error.message}`,
  );
}

export function reportTransientError(
  error: unknown,
  attempt: number,
  secrets: readonly string[] = [],
): void {
  const detail = sanitizeText(
    error instanceof Error ? error.message : String(error),
    secrets,
  );
  console.error(
    `Transient CI read error (attempt ${String(attempt)}); retrying. This does not mean CI failed. ${detail}`,
  );
}

function quotaCallbacks(observer: CiObserver) {
  const secrets = [observer.github.token, observer.woodpecker.token];
  return {
    rateLimited: reportRateLimit,
    transientError: (error: unknown, attempt: number) => {
      reportTransientError(error, attempt, secrets);
    },
  };
}

/** The PR's current head, read through quota refusals until the deadline. */
function initialPr(
  observer: CiObserver,
  number: number,
  signal: AbortSignal,
  deadline: number | null,
): Promise<Awaited<ReturnType<GitHubClient["pr"]>> | null> {
  return readThroughQuota(
    () => observer.github.pr(number, signal),
    signal,
    deadline,
    quotaCallbacks(observer),
  );
}

/** Print the start line and, inside an agent harness, how to hold the wait cheaply. */
export function announceWait(line: string): void {
  console.error(line);
  const hint = agentWaitHint(Bun.env);
  if (hint !== null) console.error(hint);
}

/**
 * Run one cancellable foreground wait. SIGINT and SIGTERM end it with 130 and
 * 143 instead of a CI verdict.
 */
export async function withCancellation(
  run: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const controller = new AbortController();
  const cancellation = { exit: 0 };
  const interrupt = () => {
    cancellation.exit = 130;
    controller.abort();
  };
  const terminate = () => {
    cancellation.exit = 143;
    controller.abort();
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    await run(controller.signal);
  } catch (error) {
    if (cancellation.exit === 0) throw error;
    process.exitCode = cancellation.exit;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
    controller.abort();
  }
}

export type PrWaitOptions = {
  head?: string | undefined;
  timeoutMs?: number | undefined;
  until: "first-failure" | "settled";
  mainPolicy: MainPolicy;
};

/** Pin the PR head and wait until it is ready or actionable. */
export async function waitForPr(
  number: number,
  observer: CiObserver,
  options: PrWaitOptions,
  signal: AbortSignal,
): Promise<WaitResult> {
  const started = Date.now();
  const deadline =
    options.timeoutMs === undefined ? null : started + options.timeoutMs;
  const initial = await initialPr(observer, number, signal, deadline);
  if (initial === null) return timeoutResult(null, started);
  const head = options.head ?? initial.head.sha;
  announceWait(
    `Waiting for PR #${String(number)} @ ${head.slice(0, 12)}. Long queues and builds are expected; keep this process running. Use toolkit ci load for capacity information.`,
  );
  return waitForCi(
    {
      head,
      until: options.until,
      mainPolicy: options.mainPolicy,
      ...(deadline === null
        ? {}
        : { timeoutMs: Math.max(0, deadline - Date.now()) }),
      signal,
    },
    {
      snapshot: (read, force) => observer.snapshot(number, read, force),
      subscribe: (read, wake, connected, fatal) =>
        watchEvents(observer.woodpecker, {
          signal: read,
          wake,
          connected,
          fatal,
          prNumber: number,
          prCommit: (commit) => {
            observer.notePrCommit(number, commit);
          },
        }),
      ...quotaCallbacks(observer),
      heartbeat: (snapshot) => {
        console.error(
          `Still waiting for PR #${String(number)}; pipeline ${snapshot?.pipeline?.status ?? "not created"}. Long waits are expected.`,
        );
      },
    },
  );
}

async function runWait(
  number: number,
  observer: CiObserver,
  options: CiOptions,
): Promise<void> {
  await (options.claimPr === undefined
    ? recordPrOwnershipForTarget(number, {
        source: "toolkit:ci-wait",
        repo: observer.github.repo,
      })
    : options.claimPr(number, observer.github.repo));
  await withCancellation(async (signal) => {
    const result = await waitForPr(
      number,
      observer,
      { ...options, mainPolicy: "report" },
      signal,
    );
    await reportResult(result, observer, options.json, { signal });
  });
}

async function reportMainWait(
  result: LoopResult<MainRunSnapshot>,
  observer: CiObserver,
  json: boolean,
  signal?: AbortSignal,
): Promise<void> {
  const report = await mainWaitReport(result, observer, signal);
  console.log(
    sanitizeText(
      json ? JSON.stringify(report, null, 2) : formatMainWait(report),
      [observer.github.token, observer.woodpecker.token],
    ),
  );
  process.exitCode = EXIT_CODES[result.verdict.outcome];
}

/**
 * Wait for main. Pinned (default): one commit's own verifying run passes or
 * fails. `--follow`: re-read main's tip every poll and return only when the
 * current tip passes, so a failed commit waits for the fix that follows it.
 */
async function runMainWait(
  observer: CiObserver,
  options: CiOptions,
): Promise<void> {
  await withCancellation(async (signal) => {
    const started = Date.now();
    const deadline =
      options.timeoutMs === undefined ? null : started + options.timeoutMs;
    const follow = options.follow === true;
    // The pinned commit and its ancestry are GitHub reads too; a quota
    // refusal before the loop starts must wait, not end the command.
    const callbacks = quotaCallbacks(observer);
    const sha = await readThroughQuota(
      () =>
        options.head === undefined
          ? readMainTip(observer.github, signal)
          : resolveMainHeadSha(observer.github, options.head, signal),
      signal,
      deadline,
      callbacks,
    );
    const onMain =
      sha === null || follow
        ? sha
        : await readThroughQuota(
            async () => {
              await assertOnMain(observer.github, sha, signal);
              return sha;
            },
            signal,
            deadline,
            callbacks,
          );
    if (sha === null || onMain === null) {
      await reportMainWait(
        timeoutResult<MainRunSnapshot>(null, started),
        observer,
        options.json,
        signal,
      );
      return;
    }
    announceWait(
      follow
        ? `Following main from ${sha.slice(0, 12)} until its current tip passes. Long queues and builds are expected; keep this process running.`
        : `Waiting for main @ ${sha.slice(0, 12)}. Long queues and builds are expected; keep this process running. Use toolkit ci load for capacity information.`,
    );
    const result = await waitFor<MainRunSnapshot>(
      {
        ...(deadline === null
          ? {}
          : { timeoutMs: Math.max(0, deadline - Date.now()) }),
        signal,
      },
      {
        snapshot: (read) =>
          follow
            ? getFollowedMainSnapshot(
                observer.github,
                observer.woodpecker,
                sha,
                read,
              )
            : getMainRun(observer.github, observer.woodpecker, sha, read),
        evaluate: (snapshot) =>
          Promise.resolve({
            snapshot,
            verdict: follow
              ? evaluateFollowedMain(snapshot)
              : evaluateMainRun(snapshot),
          }),
        subscribe: (read, wake, connected, fatal) =>
          watchEvents(observer.woodpecker, {
            signal: read,
            wake,
            connected,
            fatal,
            prNumber: null,
          }),
        ...callbacks,
        heartbeat: (snapshot) => {
          console.error(
            `Still waiting for main @ ${(snapshot?.sha ?? sha).slice(0, 12)}; pipeline ${snapshot?.run?.status ?? "not created"}. Long waits are expected.`,
          );
        },
      },
    );
    await reportMainWait(result, observer, options.json, signal);
  });
}

async function showLoad(
  config: Awaited<ReturnType<typeof loadWoodpeckerConfig>>,
  json: boolean,
): Promise<void> {
  const report = await ciLoad(config, AbortSignal.timeout(60_000));
  const text = json ? JSON.stringify(report, null, 2) : formatLoad(report);
  console.log(sanitizeText(text, [config.token]));
  const sections = [
    report.queue,
    report.admission,
    report.cpu,
    report.memory,
    report.disk,
    report.ioPressure,
    report.pods,
  ];
  process.exitCode = sections.some((s) => !s.available) ? 2 : 0;
}

async function showMain(observer: CiObserver, json: boolean): Promise<void> {
  const main = await getMainStatus(observer.github, observer.woodpecker);
  const secrets = [observer.github.token, observer.woodpecker.token];
  const diagnostics =
    main.state === "red"
      ? await pipelineDiagnostics(
          mainFailure(main),
          observer.woodpecker,
          secrets,
        )
      : [];
  const incident = await redMainIncident(main.state === "red");
  const report = {
    ...summarizeMain(main, observer),
    diagnostics,
    coordination: await coordinationSummary(["main", "ci"]),
    ...(incident === undefined ? {} : { incident }),
    guidance:
      main.state === "red"
        ? "Main is red. Check the main-ci incident below (toolkit incident wait INC-N, or take it if you caused it) and read active threads with toolkit forum list --json; follow an owned recovery, repair main if your changes caused the failure, or claim/post a notice (--owner me) to fix an unowned blocker when no better owner is working on it. Otherwise continue your task."
        : "Pending builds are expected; main's current build is shown separately from its last verdict.",
  };
  const text = [
    `MAIN ${main.state.toUpperCase()} @ ${main.headSha.slice(0, 12)}`,
    ...diagnostics.map((diagnostic) =>
      [
        diagnostic.workflow,
        ...(diagnostic.error === null || diagnostic.error === ""
          ? []
          : [diagnostic.error]),
        ...(diagnostic.logs === "" ? [] : [diagnostic.logs]),
        diagnostic.command,
      ].join("\n"),
    ),
    report.guidance,
    formatCoordination(report.coordination) + incidentSuffix(incident),
  ].join("\n");
  console.log(
    sanitizeText(json ? JSON.stringify(report, null, 2) : text, secrets),
  );
  process.exitCode = main.state === "red" ? 5 : 0;
}

async function execute(
  action: "wait" | "explain" | "main",
  pr: string | undefined,
  observer: CiObserver,
  options: CiOptions,
): Promise<void> {
  if (action === "wait" && options.main) {
    await runMainWait(observer, options);
    return;
  }
  if (action === "main" || options.main) {
    await showMain(observer, options.json);
    return;
  }
  const number = await resolvePrNumber(pr);
  if (action === "wait") {
    await runWait(number, observer, options);
    return;
  }
  const snapshot = await observer.snapshot(number, undefined, true);
  const verdict = evaluateReadiness(
    snapshot,
    options.head ?? snapshot.pr.head.sha,
    options.until,
  );
  const selfExplain = `toolkit ci explain ${String(snapshot.pr.number)}`;
  await reportResult(
    {
      snapshot,
      verdict: {
        ...verdict,
        commands: verdict.commands.filter((command) => command !== selfExplain),
      },
      elapsedMs: 0,
    },
    observer,
    options.json,
    { coordination: await coordinationSummary(["main", "ci"]) },
  );
}

export async function ciCommand(
  action: "wait" | "explain" | "load" | "main" | "timings" | "maintenance",
  pr: string | undefined,
  options: CiOptions,
): Promise<void> {
  const secrets: string[] = [];
  try {
    const config = await loadWoodpeckerConfig();
    secrets.push(config.token);
    if (action === "timings") {
      const until = Date.now() / 1000;
      const since = until - (options.sinceMs ?? 259_200_000) / 1000;
      const pipelines = await pipelineHistory(config, since, until);
      const evidence = await latencyEvidence(pipelines, config);
      const report = latencyReport(pipelines, since, until, evidence);
      const out = options.json
        ? JSON.stringify(report, null, 2)
        : formatLatency(report);
      console.log(sanitizeText(out, secrets));
      return;
    }
    if (action === "maintenance") {
      const report = await ciMaintenance(config);
      console.log(sanitizeText(JSON.stringify(report, null, 2), secrets));
      return;
    }
    if (action === "load") {
      await showLoad(config, options.json);
      return;
    }
    const token = await githubToken();
    secrets.push(token);
    const observer = new CiObserver(GitHubClient.shared(token), config);
    await execute(action, pr, observer, options);
  } catch (error) {
    reportCommandError(error, secrets, options.json);
  }
}
