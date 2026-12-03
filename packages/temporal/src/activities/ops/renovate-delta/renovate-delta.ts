import { Context } from "@temporalio/activity";
import { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { RenovateCandidateEnrichment } from "@shepherdjerred/ops-model/facets.ts";
import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { createRenovateStore } from "#activities/renovate/store.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import {
  CHANGELOG_CONCURRENCY,
  fetchCandidateChangelogEvidence,
  mapWithBoundedConcurrency,
  MAX_CACHE_MISSES_PER_RUN,
  type ChangelogLookupCache,
} from "./changelog-fetcher.ts";
import {
  collectLiveClusterSnapshot,
  createInClusterConnection,
  EMPTY_CLUSTER_SNAPSHOT,
  type LiveClusterSnapshot,
} from "./cluster-versions.ts";
import {
  isRenovateLlmDeltaEnabled,
  synthesizeRenovateVersionDelta,
  type LlmTextGenerator,
} from "./llm-synthesizer.ts";
import {
  collectRankedReleaseRanges,
  resolveRankedReleaseRange,
} from "./ranked-targets.ts";
import { fetchMainRepoManifests, type MainRepoManifests } from "./repo-pins.ts";
import {
  createS3RenovateDeltaStore,
  type CachedEnrichment,
  type RenovateDeltaStore,
} from "./s3-cache.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const MONOREPO_OWNER = "shepherdjerred";
const MONOREPO_NAME = "monorepo";
const INCOMPLETE_RETRY_MS = 24 * 60 * 60 * 1000;
const log = createStructuredLogger("ops.renovate-delta");

export type RenovateDeltaEnrichmentResult =
  | { readonly skipped: true; readonly reason: string }
  | {
      readonly skipped: false;
      readonly updatedAt: string;
      readonly totalCandidates: number;
      readonly cacheHits: number;
      readonly synthesizedCount: number;
      readonly deferredMisses: number;
      readonly indexedBranches: number;
    };

type RenovateDeltaDependencies = {
  readonly isFlagEnabled?: () => Promise<boolean>;
  readonly readRanking?: () => Promise<RenovateRankingSnapshot | undefined>;
  readonly github?: Pick<
    GitHubClient,
    "releasesBetweenWithCoverage" | "compareCommits"
  >;
  readonly loadManifests?: (ref: string) => Promise<MainRepoManifests>;
  readonly loadClusterSnapshot?: () => Promise<LiveClusterSnapshot>;
  readonly store?: RenovateDeltaStore;
  readonly generateLlmText?: LlmTextGenerator;
  readonly fetchImpl?: Fetch;
  readonly now?: () => Date;
  readonly maxMissesPerRun?: number;
};

function activityContext(): Context | undefined {
  try {
    return Context.current();
  } catch {
    // Focused tests exercise the Activity pipeline outside Temporal.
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

function pendingSummary(
  candidate: ResolvedRenovateCandidate,
): RenovateCandidateEnrichment {
  return {
    packageName: candidate.packageName,
    currentVersion: candidate.effectiveFromVersion,
    targetVersion: candidate.targetVersion,
    currentDigest: candidate.currentDigest ?? null,
    targetDigest: candidate.targetDigest ?? null,
    state: "pending",
  };
}

function reusableItem(
  item: CachedEnrichment | undefined,
  now: number,
): CachedEnrichment | undefined {
  if (item === undefined || item.summary.state === "pending") return undefined;
  return item.summary.state === "complete" ||
    now - Date.parse(item.checkedAt) < INCOMPLETE_RETRY_MS
    ? item
    : undefined;
}

function wasAttempted(item: CachedEnrichment | undefined): number {
  return Number(item !== undefined && item.summary.state !== "pending");
}

async function enrichOne(input: {
  candidate: ResolvedRenovateCandidate;
  github: NonNullable<RenovateDeltaDependencies["github"]>;
  releaseCache: ChangelogLookupCache;
  deps: RenovateDeltaDependencies;
  now: Date;
}): Promise<CachedEnrichment> {
  const { candidate, github, releaseCache, deps } = input;
  const evidence = await fetchCandidateChangelogEvidence({
    candidate,
    github,
    releaseCache,
    ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
  });
  const delta = await synthesizeRenovateVersionDelta({
    candidate,
    evidence,
    now: input.now,
    ...(deps.generateLlmText === undefined
      ? {}
      : { generateLlmText: deps.generateLlmText }),
  });
  const state =
    evidence.evidenceSource === "none"
      ? "unavailable"
      : evidence.complete === true && delta.synthesisSucceeded
        ? "complete"
        : "partial";
  return {
    key: candidate.cacheKey,
    checkedAt: input.now.toISOString(),
    summary: { ...pendingSummary(candidate), state, delta },
  };
}

async function enrichRankedSnapshot(
  snapshot: RenovateRankingSnapshot,
  deps: RenovateDeltaDependencies,
  context: Context | undefined,
): Promise<RenovateDeltaEnrichmentResult> {
  const token = readOnlyGithubToken();
  const github =
    deps.github ??
    new GitHubClient({
      owner: MONOREPO_OWNER,
      name: MONOREPO_NAME,
      token,
    });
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
  const pending = ranges.filter(
    ({ candidate }) =>
      reusableItem(priorByKey.get(candidate.cacheKey), now.getTime()) ===
      undefined,
  );
  // Finish untouched targets before retrying partial or unavailable evidence.
  pending.sort(
    (left, right) =>
      wasAttempted(priorByKey.get(left.candidate.cacheKey)) -
      wasAttempted(priorByKey.get(right.candidate.cacheKey)),
  );
  const selected = pending.slice(
    0,
    deps.maxMissesPerRun ?? MAX_CACHE_MISSES_PER_RUN,
  );
  const releaseCache: ChangelogLookupCache = new Map();
  const completed = await mapWithBoundedConcurrency(
    selected,
    CHANGELOG_CONCURRENCY,
    async ({ candidate }) => {
      context?.cancellationSignal.throwIfAborted();
      const priorItem = reusableItem(
        await store.getItem(candidate.cacheKey),
        now.getTime(),
      );
      if (priorItem !== undefined) {
        return { item: priorItem, cacheHit: true };
      }
      const item = await enrichOne({
        candidate,
        github,
        releaseCache,
        deps,
        now,
      });
      context?.cancellationSignal.throwIfAborted();
      const persisted = await store.putItem(item);
      context?.heartbeat({ phase: "enrich-target", key: persisted.key });
      return { item: persisted, cacheHit: false };
    },
  );
  const currentByKey = new Map(completed.map(({ item }) => [item.key, item]));
  const updatedAt = now.toISOString();
  const byCandidate: Record<string, CachedEnrichment[]> = {};
  for (const { range, candidate } of ranges) {
    const item = currentByKey.get(candidate.cacheKey) ??
      priorByKey.get(candidate.cacheKey) ?? {
        key: candidate.cacheKey,
        checkedAt: updatedAt,
        summary: pendingSummary(candidate),
      };
    for (const id of range.candidateIds) {
      (byCandidate[id] ??= []).push(item);
    }
  }
  context?.cancellationSignal.throwIfAborted();
  context?.heartbeat({ phase: "write-index" });
  await store.putLatestIndex({
    baseSha: snapshot.baseSha,
    scannedAt: snapshot.scannedAt,
    updatedAt,
    byCandidate,
  });
  const synthesizedCount = completed.filter(({ cacheHit }) => !cacheHit).length;
  return {
    skipped: false,
    updatedAt,
    totalCandidates: ranges.length,
    cacheHits:
      ranges.length - pending.length + completed.length - synthesizedCount,
    synthesizedCount,
    deferredMisses: pending.length - selected.length,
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
