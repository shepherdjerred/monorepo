import { Context } from "@temporalio/activity";
import { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { createTemporalLlmRuntime } from "#activities/agent/synthesis-runtime.ts";
import { createRenovateStore } from "#activities/renovate/store.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import { openAiWorkloadKey } from "#shared/agent/openai-workload-credentials.ts";
import type { ChangelogEvidence } from "./evidence/changelog-result.ts";
import {
  CHANGELOG_CONCURRENCY,
  fetchCandidateChangelogEvidence,
  mapWithBoundedConcurrency,
  MAX_CACHE_MISSES_PER_RUN,
} from "./changelog-fetcher.ts";
import {
  collectLiveClusterSnapshot,
  createInClusterConnection,
  EMPTY_CLUSTER_SNAPSHOT,
  type LiveClusterSnapshot,
} from "./cluster-versions.ts";
import type {
  ChangelogClient,
  ChangelogLookupCache,
  TagLookupCache,
} from "./github-release-evidence.ts";
import {
  generateRenovateSummary,
  isRenovateLlmDeltaEnabled,
  synthesizeRenovateVersionDelta,
  type LlmTextGenerator,
} from "./llm-synthesizer.ts";
import { RenovateProviderBudget } from "./provider-budget.ts";
import {
  collectRankedReleaseRanges,
  resolveRankedReleaseRange,
  type RankedReleaseRange,
} from "./ranked-targets.ts";
import { fetchMainRepoManifests, type MainRepoManifests } from "./repo-pins.ts";
import {
  buildEnrichedCacheItem,
  effectiveReason,
  pendingSummary,
  runWebResearchJob,
  selectResearchJobs,
  type StageOneResult,
} from "./research-stage.ts";
import {
  createS3RenovateDeltaStore,
  type RenovateDeltaStore,
} from "./s3-cache.ts";
import type { CachedEnrichment } from "./cache/index.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";
import {
  MAX_WEB_RESEARCH_PER_RUN,
  RESEARCH_CONCURRENCY,
  runtimeWebResearchLlm,
  type WebResearchLlm,
} from "./web-researcher.ts";

const MONOREPO_OWNER = "shepherdjerred";
const MONOREPO_NAME = "monorepo";
const TERMINAL_NO_NOTES_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESEARCHED_PARTIAL_TTL_MS = 24 * 60 * 60 * 1000;
const TRANSIENT_RETRY_MS = 15 * 60 * 1000;
const WALL_CLOCK_BUDGET_MS = 5.5 * 60 * 1000;
const log = createStructuredLogger("ops.renovate-delta");

export type RenovateDeltaEnrichmentResult =
  | { readonly skipped: true; readonly reason: string }
  | {
      readonly skipped: false;
      readonly updatedAt: string;
      readonly totalCandidates: number;
      readonly cacheHits: number;
      readonly synthesizedCount: number;
      readonly researchedCount?: number;
      readonly deferredMisses: number;
      readonly providerBudget?: {
        readonly code: string;
        readonly deferredResearch: number;
      };
      readonly indexedBranches: number;
    };

export type RenovateDeltaDependencies = {
  readonly isFlagEnabled?: () => Promise<boolean>;
  readonly readRanking?: () => Promise<RenovateRankingSnapshot | undefined>;
  readonly github?: ChangelogClient;
  readonly loadManifests?: (ref: string) => Promise<MainRepoManifests>;
  readonly loadClusterSnapshot?: () => Promise<LiveClusterSnapshot>;
  readonly store?: RenovateDeltaStore;
  readonly generateLlmText?: LlmTextGenerator;
  readonly researchLlm?: WebResearchLlm;
  readonly enableWebResearch?: boolean;
  readonly maxWebResearchPerRun?: number;
  readonly wallClockBudgetMs?: number;
  readonly fetchImpl?: Fetch;
  readonly now?: () => Date;
  readonly maxMissesPerRun?: number;
};

function activityContext(): Context | undefined {
  try {
    return Context.current();
  } catch {
    return undefined;
  }
}

async function defaultLoadClusterSnapshot(): Promise<LiveClusterSnapshot> {
  const connection = createInClusterConnection();
  if (connection === undefined) return EMPTY_CLUSTER_SNAPSHOT;
  try {
    return await collectLiveClusterSnapshot(connection);
  } catch {
    log("warning", "Live cluster version inspection unavailable");
    return EMPTY_CLUSTER_SNAPSHOT;
  }
}

async function createReadOnlyGitHubToken(): Promise<string> {
  const installation = await createGitHubAppInstallationToken({
    permissions: { contents: "read" },
  });
  return installation.token;
}

function readOnlyGithubToken(): () => Promise<string> {
  let tokenPromise: Promise<string> | undefined;
  return () => {
    tokenPromise ??= createReadOnlyGitHubToken();
    return tokenPromise;
  };
}

function reusableItem(
  item: CachedEnrichment | undefined,
  nowMs: number,
): CachedEnrichment | undefined {
  if (item === undefined || item.summary.state === "pending") return undefined;
  if (item.summary.state === "complete") return item;
  const ageMs = nowMs - Date.parse(item.checkedAt);
  const reason = effectiveReason(item);
  if (reason === "digest-only" || reason === "verified-no-notes") {
    return ageMs < TERMINAL_NO_NOTES_TTL_MS ? item : undefined;
  }
  if (reason === "fetch-failed" || reason === "synthesis-failed") {
    return ageMs < TRANSIENT_RETRY_MS ? item : undefined;
  }
  if (reason === "research-deferred") return undefined;
  return ageMs < RESEARCHED_PARTIAL_TTL_MS ? item : undefined;
}

function wasAttempted(item: CachedEnrichment | undefined): number {
  return Number(item !== undefined && item.summary.state !== "pending");
}

function isWebResearchEnabled(deps: RenovateDeltaDependencies): boolean {
  if (deps.enableWebResearch !== undefined) return deps.enableWebResearch;
  if (deps.researchLlm !== undefined) return true;
  return openAiWorkloadKey("renovate-enrichment") !== undefined;
}

type FetchEvidence = (
  candidate: ResolvedRenovateCandidate,
) => Promise<ChangelogEvidence>;

type RunGeneration = {
  readonly budget: RenovateProviderBudget;
  readonly synthesize: LlmTextGenerator;
  readonly research: WebResearchLlm;
};

function createRunGeneration(deps: RenovateDeltaDependencies): RunGeneration {
  const budget = new RenovateProviderBudget();
  let runtime: ReturnType<typeof createTemporalLlmRuntime> | undefined;
  const getRuntime = () =>
    (runtime ??= createTemporalLlmRuntime("renovate-enrichment", budget.run));
  return {
    budget,
    synthesize:
      deps.generateLlmText ??
      ((prompt) => generateRenovateSummary(prompt, getRuntime())),
    research:
      deps.researchLlm ??
      ((request) => runtimeWebResearchLlm(request, getRuntime())),
  };
}

function createEvidenceFetcher(
  github: ChangelogClient,
  now: Date,
  fetchImpl: Fetch | undefined,
): FetchEvidence {
  const releaseCache: ChangelogLookupCache = new Map();
  const tagCache: TagLookupCache = new Map();
  return (candidate) =>
    fetchCandidateChangelogEvidence({
      candidate,
      github,
      releaseCache,
      tagCache,
      now,
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
    });
}

async function runDeterministicStage(input: {
  readonly selected: readonly {
    readonly candidate: ResolvedRenovateCandidate;
  }[];
  readonly fetchEvidence: FetchEvidence;
  readonly store: RenovateDeltaStore;
  readonly generation: RunGeneration;
  readonly now: Date;
  readonly context: Context | undefined;
}): Promise<StageOneResult[]> {
  const results = await mapWithBoundedConcurrency(
    input.selected,
    CHANGELOG_CONCURRENCY,
    async ({ candidate }): Promise<StageOneResult | undefined> => {
      input.context?.cancellationSignal.throwIfAborted();
      const priorItem = reusableItem(
        await input.store.getItem(candidate.cacheKey),
        input.now.getTime(),
      );
      if (priorItem !== undefined) {
        return {
          candidate,
          item: priorItem,
          evidence: undefined,
          cacheHit: true,
        };
      }
      const evidence = await input.fetchEvidence(candidate);
      if (
        evidence.evidenceSource !== "none" &&
        input.generation.budget.failure !== undefined
      )
        return undefined;
      const attempt = input.generation.budget.attempt();
      const delta = await synthesizeRenovateVersionDelta({
        candidate,
        evidence,
        now: input.now,
        generateLlmText: (prompt) =>
          attempt.run(() => input.generation.synthesize(prompt)),
      });
      if (attempt.state.deferred) return undefined;
      const item = buildEnrichedCacheItem({
        candidate,
        evidence,
        delta,
        checkedAt: input.now.toISOString(),
      });
      input.context?.cancellationSignal.throwIfAborted();
      const persisted = await input.store.putItem(item);
      input.context?.heartbeat({ phase: "enrich-target", key: persisted.key });
      return { candidate, item: persisted, evidence, cacheHit: false };
    },
  );
  return results.filter((result) => result !== undefined);
}

async function runResearchStage(input: {
  readonly stageOne: readonly StageOneResult[];
  readonly ranges: readonly { readonly candidate: ResolvedRenovateCandidate }[];
  readonly priorByKey: ReadonlyMap<string, CachedEnrichment>;
  readonly currentByKey: Map<string, CachedEnrichment>;
  readonly fetchEvidence: FetchEvidence;
  readonly store: RenovateDeltaStore;
  readonly deps: RenovateDeltaDependencies;
  readonly generation: RunGeneration;
  readonly now: Date;
  readonly startedAtMs: number;
  readonly context: Context | undefined;
}): Promise<{ researched: number; deferred: number }> {
  if (!isWebResearchEnabled(input.deps)) return { researched: 0, deferred: 0 };
  const jobs = selectResearchJobs(
    input.stageOne,
    input.ranges,
    input.priorByKey,
    input.deps.maxWebResearchPerRun ?? MAX_WEB_RESEARCH_PER_RUN,
  );
  let researchedCount = 0;
  let deferredCount = 0;
  const wallClockBudgetMs =
    input.deps.wallClockBudgetMs ?? WALL_CLOCK_BUDGET_MS;
  await mapWithBoundedConcurrency(jobs, RESEARCH_CONCURRENCY, async (job) => {
    if (Date.now() - input.startedAtMs >= wallClockBudgetMs) return;
    if (input.generation.budget.failure !== undefined) {
      deferredCount += 1;
      return;
    }
    input.context?.cancellationSignal.throwIfAborted();
    const evidence =
      job.mode === "upgrade-noisy" && job.evidence === undefined
        ? await input.fetchEvidence(job.candidate)
        : job.evidence;
    if (job.mode === "upgrade-noisy" && evidence?.complete !== true) return;
    const attempt = input.generation.budget.attempt();
    const updated = await runWebResearchJob({
      job: { ...job, evidence },
      researchLlm: (request) =>
        attempt.run(() => input.generation.research(request)),
      generateLlmText: (prompt) =>
        attempt.run(() => input.generation.synthesize(prompt)),
      fetchImpl: input.deps.fetchImpl,
      now: new Date(input.now.getTime() + 1000),
      signal: input.context?.cancellationSignal,
    });
    if (attempt.state.deferred) {
      deferredCount += 1;
      return;
    }
    if (updated === undefined) return;
    input.context?.cancellationSignal.throwIfAborted();
    const persisted = await input.store.putItem(updated);
    input.currentByKey.set(persisted.key, persisted);
    researchedCount += 1;
    input.context?.heartbeat({ phase: "web-research", key: persisted.key });
  });
  return { researched: researchedCount, deferred: deferredCount };
}

function indexByCandidate(
  ranges: readonly {
    readonly range: RankedReleaseRange;
    readonly candidate: ReturnType<typeof resolveRankedReleaseRange>;
  }[],
  currentByKey: ReadonlyMap<string, CachedEnrichment>,
  priorByKey: ReadonlyMap<string, CachedEnrichment>,
  updatedAt: string,
): Record<string, CachedEnrichment[]> {
  const byCandidate: Record<string, CachedEnrichment[]> = {};
  for (const { range, candidate } of ranges) {
    // Keep identical v1 ranges visible while the refresh budget catches up.
    const legacy = priorByKey.get(candidate.legacyCacheKey);
    const item = currentByKey.get(candidate.cacheKey) ??
      priorByKey.get(candidate.cacheKey) ??
      (legacy?.summary.state === "pending" ? undefined : legacy) ?? {
        key: candidate.cacheKey,
        checkedAt: updatedAt,
        summary: pendingSummary(candidate),
      };
    for (const id of range.candidateIds) {
      (byCandidate[id] ??= []).push(item);
    }
  }
  return byCandidate;
}

async function enrichRankedSnapshot(
  snapshot: RenovateRankingSnapshot,
  deps: RenovateDeltaDependencies,
  context: Context | undefined,
): Promise<RenovateDeltaEnrichmentResult> {
  const startedAtMs = Date.now();
  const token = readOnlyGithubToken();
  const github: ChangelogClient =
    deps.github ??
    new GitHubClient({ owner: MONOREPO_OWNER, name: MONOREPO_NAME, token });
  const store = deps.store ?? createS3RenovateDeltaStore();
  const now = (deps.now ?? (() => new Date()))();
  context?.heartbeat({ phase: "collect-sources" });
  const [manifests, cluster, prior] = await Promise.all([
    deps.loadManifests?.(snapshot.baseSha) ??
      fetchMainRepoManifests({
        owner: MONOREPO_OWNER,
        name: MONOREPO_NAME,
        ref: snapshot.baseSha,
        token,
      }),
    (deps.loadClusterSnapshot ?? defaultLoadClusterSnapshot)(),
    store.getLatestIndex(),
  ]);
  context?.cancellationSignal.throwIfAborted();

  const ranges = collectRankedReleaseRanges(snapshot, now.getTime()).map(
    (range) => ({
      range,
      candidate: resolveRankedReleaseRange(range, manifests, cluster),
    }),
  );
  const priorByKey = new Map(
    Object.values(prior?.byCandidate ?? {})
      .flat()
      .map((item) => [item.key, item]),
  );
  const pending = ranges
    .filter(
      ({ candidate }) =>
        reusableItem(priorByKey.get(candidate.cacheKey), now.getTime()) ===
        undefined,
    )
    .toSorted(
      (left, right) =>
        wasAttempted(priorByKey.get(left.candidate.cacheKey)) -
        wasAttempted(priorByKey.get(right.candidate.cacheKey)),
    );
  const selected = pending.slice(
    0,
    deps.maxMissesPerRun ?? MAX_CACHE_MISSES_PER_RUN,
  );

  const fetchEvidence = createEvidenceFetcher(github, now, deps.fetchImpl);
  const generation = createRunGeneration(deps);
  const stageOne = await runDeterministicStage({
    selected,
    fetchEvidence,
    store,
    generation,
    now,
    context,
  });
  const currentByKey = new Map(stageOne.map(({ item }) => [item.key, item]));
  const research = await runResearchStage({
    stageOne,
    ranges,
    priorByKey,
    currentByKey,
    fetchEvidence,
    store,
    deps,
    generation,
    now,
    startedAtMs,
    context,
  });
  const providerBudget = generation.budget.report(
    selected.length - stageOne.length,
    research.deferred,
  );

  const updatedAt = now.toISOString();
  const byCandidate = indexByCandidate(
    ranges,
    currentByKey,
    priorByKey,
    updatedAt,
  );
  context?.cancellationSignal.throwIfAborted();
  context?.heartbeat({ phase: "write-index" });
  await store.putLatestIndex({
    baseSha: snapshot.baseSha,
    scannedAt: snapshot.scannedAt,
    updatedAt,
    byCandidate,
  });
  const synthesizedCount = stageOne.filter(({ cacheHit }) => !cacheHit).length;
  return {
    skipped: false,
    updatedAt,
    totalCandidates: ranges.length,
    cacheHits:
      ranges.length - pending.length + stageOne.length - synthesizedCount,
    synthesizedCount,
    researchedCount: research.researched,
    deferredMisses: pending.length - stageOne.length,
    ...(providerBudget === undefined ? {} : { providerBudget }),
    indexedBranches: Object.keys(byCandidate).length,
  };
}

export async function runRenovateDeltaEnrichmentPipeline(
  deps: RenovateDeltaDependencies = {},
): Promise<RenovateDeltaEnrichmentResult> {
  const context = activityContext();
  context?.heartbeat({ phase: "check-flag" });
  if (!(await (deps.isFlagEnabled ?? isRenovateLlmDeltaEnabled)())) {
    return { skipped: true, reason: "flag-disabled" };
  }
  const snapshot =
    deps.readRanking === undefined
      ? await createRenovateStore().readRanking()
      : await deps.readRanking();
  return snapshot === undefined
    ? { skipped: true, reason: "no-ranking" }
    : await enrichRankedSnapshot(snapshot, deps, context);
}

export async function enrichRenovateVersionDeltas(): Promise<RenovateDeltaEnrichmentResult> {
  return await runRenovateDeltaEnrichmentPipeline();
}

export const renovateDeltaActivities = { enrichRenovateVersionDeltas };
export type RenovateDeltaActivities = typeof renovateDeltaActivities;
