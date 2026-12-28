import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import {
  GATEWAY_WORKLOAD_OF,
  openAiWorkloadKey,
} from "#shared/agent/openai-workload-credentials.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateCandidateEnrichment,
  RenovateEnrichmentReason,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  hasIntermediateReleases,
  releaseNotesReason,
  type ChangelogEvidence,
} from "./evidence/changelog-result.ts";
import { dedupeRenovateLinks } from "./changelog-fetcher.ts";
import {
  synthesizeRenovateVersionDelta,
  type LlmTextGenerator,
} from "./llm-synthesizer.ts";
import type { CachedEnrichment } from "./cache/index.ts";
import { hasWebResearchAttempt } from "./s3-cache.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";
import {
  researchCandidateReleaseNotes,
  type WebResearchLlm,
} from "./web-researcher.ts";

export type StageOneResult = {
  readonly candidate: ResolvedRenovateCandidate;
  readonly item: CachedEnrichment;
  readonly evidence: ChangelogEvidence | undefined;
  readonly cacheHit: boolean;
};

export type ResearchJob = {
  readonly candidate: ResolvedRenovateCandidate;
  readonly mode: "find-missing" | "upgrade-noisy";
  readonly current: CachedEnrichment;
  readonly evidence: ChangelogEvidence | undefined;
};

export function pendingSummary(
  candidate: ResolvedRenovateCandidate,
): RenovateCandidateEnrichment {
  return {
    packageName: candidate.packageName,
    ...(candidate.sourceKey === undefined
      ? {}
      : { sourceKey: candidate.sourceKey }),
    currentVersion: candidate.effectiveFromVersion,
    targetVersion: candidate.targetVersion,
    currentDigest: candidate.currentDigest ?? null,
    targetDigest: candidate.targetDigest ?? null,
    state: "pending",
  };
}

export function effectiveReason(
  item: CachedEnrichment,
): RenovateEnrichmentReason | undefined {
  return item.summary.reason ?? item.summary.delta?.reason;
}

export function buildEnrichedCacheItem(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly evidence: ChangelogEvidence;
  readonly delta: Awaited<ReturnType<typeof synthesizeRenovateVersionDelta>>;
  readonly checkedAt: string;
}): CachedEnrichment {
  const { candidate, evidence, delta, checkedAt } = input;
  const state: RenovateCandidateEnrichment["state"] =
    evidence.evidenceSource === "none"
      ? "unavailable"
      : evidence.complete === true && delta.synthesisSucceeded
        ? "complete"
        : "partial";
  const reason = delta.reason ?? evidence.reason;
  const { synthesisSucceeded: _internalFlag, ...storedDelta } = delta;
  return {
    key: candidate.cacheKey,
    checkedAt,
    ...(evidence.noisyEvidence === true
      ? { noisyEvidence: true as const }
      : {}),
    summary: {
      ...pendingSummary(candidate),
      state,
      checkedAt,
      ...(reason === undefined ? {} : { reason }),
      delta: { ...storedDelta, synthesisSucceeded: delta.synthesisSucceeded },
    },
  };
}

function isFindMissingEligible(
  current: CachedEnrichment,
  reason: RenovateEnrichmentReason | undefined,
): boolean {
  return (
    current.summary.state !== "complete" &&
    reason !== "digest-only" &&
    reason !== "verified-no-notes" &&
    reason !== "fetch-failed" &&
    reason !== "synthesis-failed"
  );
}

export function selectResearchJobs(
  stageOne: readonly StageOneResult[],
  allRanges: readonly { readonly candidate: ResolvedRenovateCandidate }[],
  priorByKey: ReadonlyMap<string, CachedEnrichment>,
  maxJobs: number,
): ResearchJob[] {
  const stageOneByKey = new Map(
    stageOne.map((entry) => [entry.candidate.cacheKey, entry]),
  );
  const findMissing: ResearchJob[] = [];
  const upgradeNoisy: ResearchJob[] = [];

  for (const { candidate } of allRanges) {
    const fresh = stageOneByKey.get(candidate.cacheKey);
    const current = fresh?.item ?? priorByKey.get(candidate.cacheKey);
    if (current === undefined || current.summary.state === "pending") continue;
    if (hasWebResearchAttempt(current)) continue;

    if (isFindMissingEligible(current, effectiveReason(current))) {
      findMissing.push({
        candidate,
        mode: "find-missing",
        current,
        evidence: fresh?.evidence,
      });
      continue;
    }

    if (
      current.summary.state === "complete" &&
      current.noisyEvidence === true &&
      (candidate.updateType === "major" || candidate.updateType === "minor")
    ) {
      upgradeNoisy.push({
        candidate,
        mode: "upgrade-noisy",
        current,
        evidence: fresh?.evidence,
      });
    }
  }
  return [...findMissing, ...upgradeNoisy].slice(0, Math.max(0, maxJobs));
}

async function synthesizeResearchEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly evidence: ChangelogEvidence;
  readonly now: Date;
  readonly generateLlmText: LlmTextGenerator | undefined;
}): Promise<CachedEnrichment> {
  const delta = await synthesizeRenovateVersionDelta({
    candidate: input.candidate,
    evidence: input.evidence,
    now: input.now,
    ...(input.generateLlmText === undefined
      ? {}
      : { generateLlmText: input.generateLlmText }),
  });
  return buildEnrichedCacheItem({
    candidate: input.candidate,
    evidence: input.evidence,
    delta,
    checkedAt: input.now.toISOString(),
  });
}

function buildFoundResearchEvidence(input: {
  readonly job: ResearchJob;
  readonly research: Extract<
    Awaited<ReturnType<typeof researchCandidateReleaseNotes>>,
    { outcome: "found" }
  >;
  readonly existingLinks: readonly NonNullable<
    NonNullable<CachedEnrichment["summary"]["delta"]>["bestLinks"]
  >[number][];
  readonly mergedAttempts: RenovateAttempt[];
}): ChangelogEvidence {
  const { job, research, existingLinks, mergedAttempts } = input;
  const { evidence, candidate, current } = job;
  const prior = current.summary.delta;
  const mergedLinks = dedupeRenovateLinks([
    { ...research.primaryLink, primary: true },
    ...research.bestLinks,
    ...existingLinks,
  ]);
  const complete =
    !hasIntermediateReleases(candidate) || evidence?.complete === true;
  return {
    evidenceSource: research.evidenceSource,
    text: evidence?.text ?? research.text,
    officialAnnouncementText: research.text,
    compareUrl: prior?.compareUrl,
    releaseUrls: [
      research.primaryLink.url,
      ...(prior?.releaseUrls ?? []),
    ].slice(0, 8),
    intermediateReleaseCount:
      evidence?.intermediateReleaseCount ?? prior?.versionsBehindCount ?? 1,
    complete,
    reason: releaseNotesReason(complete, evidence?.reason),
    bestLinks: mergedLinks,
    attempts: mergedAttempts,
    noisyEvidence: false,
  };
}

export async function runWebResearchJob(input: {
  readonly job: ResearchJob;
  readonly researchLlm: WebResearchLlm | undefined;
  readonly generateLlmText: LlmTextGenerator | undefined;
  readonly fetchImpl: Fetch | undefined;
  readonly now: Date;
  readonly signal: AbortSignal | undefined;
}): Promise<CachedEnrichment | undefined> {
  const { job, now, signal } = input;
  const existingLinks = job.current.summary.delta?.bestLinks ?? [];
  const priorAttempts = job.current.summary.delta?.attempts ?? [];
  const research = await researchCandidateReleaseNotes({
    candidate: job.candidate,
    mode: job.mode,
    existingLinks,
    priorAttempts,
    now,
    ...(input.researchLlm === undefined
      ? {}
      : { researchLlm: input.researchLlm }),
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
    ...(signal === undefined ? {} : { signal }),
  });

  const keptPrior = priorAttempts.slice(
    0,
    Math.max(0, 20 - research.attempts.length),
  );
  const mergedAttempts = [...keptPrior, ...research.attempts].slice(0, 20);
  if (research.outcome === "found") {
    return await synthesizeResearchEvidence({
      candidate: job.candidate,
      now,
      generateLlmText: input.generateLlmText,
      evidence: buildFoundResearchEvidence({
        job,
        research,
        existingLinks,
        mergedAttempts,
      }),
    });
  }

  if (research.outcome === "verified-no-notes") {
    const mergedLinks = dedupeRenovateLinks([
      ...research.bestLinks,
      ...existingLinks,
    ]);
    return await synthesizeResearchEvidence({
      candidate: job.candidate,
      now,
      generateLlmText: input.generateLlmText,
      evidence: {
        evidenceSource: "none",
        text: "",
        compareUrl: job.current.summary.delta?.compareUrl,
        releaseUrls: mergedLinks.map((l) => l.url),
        intermediateReleaseCount: undefined,
        complete: false,
        reason: "verified-no-notes",
        bestLinks: mergedLinks,
        attempts: mergedAttempts,
        noisyEvidence: false,
      },
    });
  }

  if (job.current.summary.delta === undefined) return undefined;
  const checkedAt = now.toISOString();
  return {
    ...job.current,
    checkedAt,
    summary: {
      ...job.current.summary,
      checkedAt,
      delta: {
        ...job.current.summary.delta,
        bestLinks: dedupeRenovateLinks([
          ...research.bestLinks,
          ...existingLinks,
        ]),
        attempts: mergedAttempts,
      },
    },
  };
}

/** Web research runs wherever a model call can: gateway, or the legacy key. */
export function isWebResearchEnabled(
  deps: {
    readonly enableWebResearch?: boolean;
    readonly researchLlm?: unknown;
  },
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): boolean {
  if (deps.enableWebResearch !== undefined) return deps.enableWebResearch;
  if (deps.researchLlm !== undefined) return true;
  return (
    providerCredentialsFromEnv(env, {
      workload: GATEWAY_WORKLOAD_OF["renovate-enrichment"],
    }).gateway !== undefined ||
    openAiWorkloadKey("renovate-enrichment", env) !== undefined
  );
}
