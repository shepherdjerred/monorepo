import { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import {
  defaultSeaweedDiagnosticsStore,
  fetchDiagnosticsRuns,
  type CiBudgetDiagnosticsStore,
} from "./diagnostics-s3.ts";
import type { CiBudgetAuditInput, VerifyRunDiagnostic } from "./types.ts";
import {
  extractLaneRuns,
  extractMergeTrainRuns,
  fetchPipelineDetails,
  listWindowPipelines,
  requestSignal,
  runBoundedPool,
  type CiBudgetFetch,
  type WoodpeckerAuditConfig,
  type WoodpeckerDetail,
  type WoodpeckerRequestContext,
} from "./woodpecker.ts";
import { fetchStepLogCount, selectLogTargets } from "./woodpecker-logs.ts";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const PER_REQUEST_TIMEOUT_MS = 15_000;
const DETAIL_CONCURRENCY = 4;

export type CollectCiBudgetDataOptions = {
  readonly now: Date;
  readonly windowDays?: number;
  readonly woodpecker: WoodpeckerAuditConfig;
  readonly diagnosticsStore?: CiBudgetDiagnosticsStore;
  readonly fetchImpl?: CiBudgetFetch;
  readonly readMergedPrNumbers?: (
    since: Date,
    signal: AbortSignal,
  ) => Promise<ReadonlySet<number>>;
  readonly signal: AbortSignal;
  readonly heartbeat?: (detail: string) => void;
  readonly onSourceFailure?: (source: string, error: unknown) => void;
};

export type CollectedCiBudgetData = {
  readonly input: CiBudgetAuditInput;
  readonly degradedSources: readonly string[];
};

async function defaultReadMergedPrNumbers(
  since: Date,
  signal: AbortSignal,
): Promise<ReadonlySet<number>> {
  const github = new GitHubClient({
    owner: "shepherdjerred",
    name: "monorepo",
    token: async () => {
      const auth = await createGitHubAppInstallationToken();
      return auth.token;
    },
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        signal: requestSignal(signal, PER_REQUEST_TIMEOUT_MS),
      }),
  });
  const merged = await github.mergedPullRequests(since);
  return new Set(merged.map((pr) => pr.number));
}

async function readMergedPrNumbersSafely(
  reader: (since: Date, signal: AbortSignal) => Promise<ReadonlySet<number>>,
  windowStart: Date,
  signal: AbortSignal,
  reportFailure: (source: string, error: unknown) => void,
): Promise<ReadonlySet<number> | null> {
  try {
    return await reader(windowStart, signal);
  } catch (error) {
    reportFailure("github_merged_prs", error);
    return null;
  }
}

async function collectWoodpeckerDetails(options: {
  readonly ctx: WoodpeckerRequestContext;
  readonly windowStartIso: string;
  readonly windowStartSec: number;
  readonly heartbeat: (detail: string) => void;
  readonly reportFailure: (source: string, error: unknown) => void;
}): Promise<{ readonly details: WoodpeckerDetail[]; readonly ok: boolean }> {
  try {
    const summaries = await listWindowPipelines(
      options.ctx,
      options.windowStartIso,
      options.windowStartSec,
    );
    options.heartbeat(`woodpecker:details:${String(summaries.length)}`);
    const details = await fetchPipelineDetails(
      options.ctx,
      summaries,
      options.reportFailure,
    );
    return { details, ok: true };
  } catch (error) {
    options.reportFailure("woodpecker_pipelines", error);
    return { details: [], ok: false };
  }
}

async function collectSeaweedDiagnostics(options: {
  readonly store: CiBudgetDiagnosticsStore | undefined;
  readonly windowStartMs: number;
  readonly signal: AbortSignal;
  readonly heartbeat: (detail: string) => void;
  readonly degraded: Set<string>;
  readonly reportFailure: (source: string, error: unknown) => void;
}): Promise<{ readonly runs: VerifyRunDiagnostic[]; readonly ok: boolean }> {
  if (options.store === undefined) {
    options.degraded.add("seaweedfs_diagnostics_unconfigured");
    return { runs: [], ok: false };
  }
  try {
    const runs = await fetchDiagnosticsRuns({
      store: options.store,
      windowStartMs: options.windowStartMs,
      signal: options.signal,
      heartbeat: options.heartbeat,
      onFailure: options.reportFailure,
    });
    return { runs, ok: true };
  } catch (error) {
    options.reportFailure("seaweedfs_diagnostics", error);
    return { runs: [], ok: false };
  }
}

export async function collectCiBudgetAuditData(
  options: CollectCiBudgetDataOptions,
): Promise<CollectedCiBudgetData> {
  const windowDays = options.windowDays ?? 7;
  const windowEndMs = options.now.getTime();
  const windowStartMs = windowEndMs - (windowDays / 7) * SEVEN_DAYS_MS;
  const windowStart = new Date(windowStartMs);
  const windowStartIso = windowStart.toISOString();
  const windowEndIso = options.now.toISOString();
  const fetchImpl: CiBudgetFetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init));
  const heartbeat =
    options.heartbeat ??
    (() => {
      // No-op when caller does not supply a Temporal heartbeat callback.
    });
  const degraded = new Set<string>();
  const reportFailure = (source: string, error: unknown): void => {
    degraded.add(source);
    options.onSourceFailure?.(source, error);
  };
  const wpCtx: WoodpeckerRequestContext = {
    config: options.woodpecker,
    fetchImpl,
    signal: options.signal,
  };

  heartbeat("woodpecker:list-pipelines");
  const mergedPrPromise = readMergedPrNumbersSafely(
    options.readMergedPrNumbers ?? defaultReadMergedPrNumbers,
    windowStart,
    options.signal,
    reportFailure,
  );

  const wp = await collectWoodpeckerDetails({
    ctx: wpCtx,
    windowStartIso,
    windowStartSec: Math.floor(windowStartMs / 1000),
    heartbeat,
    reportFailure,
  });

  heartbeat("woodpecker:step-logs");
  const stepLogs = await runBoundedPool(
    selectLogTargets(options.woodpecker, wp.details),
    DETAIL_CONCURRENCY,
    options.signal,
    async (target) => {
      try {
        return await fetchStepLogCount(wpCtx, target);
      } catch (error) {
        reportFailure("woodpecker_step_logs", error);
        return null;
      }
    },
  );

  const diag = await collectSeaweedDiagnostics({
    store: options.diagnosticsStore ?? defaultSeaweedDiagnosticsStore(),
    windowStartMs,
    signal: options.signal,
    heartbeat,
    degraded,
    reportFailure,
  });

  const mergedPrNumbers = await mergedPrPromise;
  if (!wp.ok && !diag.ok) {
    throw new Error(
      "CI budget audit could not reach either Woodpecker or SeaweedFS diagnostics",
    );
  }

  return {
    input: {
      windowStartIso,
      windowEndIso,
      windowDays,
      verifyRuns: diag.runs,
      laneRuns: extractLaneRuns(wp.details),
      stepLogs,
      mergeTrain: {
        mergedPrCount: mergedPrNumbers?.size ?? 0,
        trainRuns: extractMergeTrainRuns(wp.details, mergedPrNumbers),
      },
    },
    degradedSources: [...degraded].toSorted(),
  };
}
