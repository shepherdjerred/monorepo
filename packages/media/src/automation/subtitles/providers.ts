import { z } from "zod";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import { IntegrationError } from "#integrations/http.ts";
import { validateSubtitle } from "#integrations/subtitle-validation.ts";
import {
  fromAssrt,
  fromOpenSubtitles,
  SubtitleCandidateRejectedError,
  type AssrtSubtitleSearch,
} from "#automation/subtitle-sources.ts";
import type {
  SubtitleSearch,
  SubtitleSource,
} from "#domain/subtitle-maintenance/provider.ts";
import {
  fromSubhd,
  fromZimuku,
  type SubtitleLookup,
} from "#automation/subtitle-browser-sources.ts";
import { fromSubf2m } from "#automation/subtitle-maintenance/subf2m.ts";
import { scoredSubtitleSourceV1 } from "#automation/subtitle-maintenance/source-policy.ts";
import { subtitleSearchExclusionsV1 } from "#automation/subtitle-maintenance/exclusions.ts";
import {
  subtitleDeferral,
  subtitleDownloadCount,
  subtitleTargetSupport,
  tracksDailyDownloadLimit,
  type SubtitleDeferral,
} from "./provider-admission.ts";

const WAF_COOLDOWN_MS = 30 * 60_000;

type ProviderRejection = {
  rejected: true;
  reason: string;
  details: { filename?: string; description?: string };
};

export type SubtitleSourceLoader = (
  context: MediaAutomationContext,
  input: SubtitleSearch,
) => Promise<SubtitleLookup>;
export const defaultSources: Readonly<Record<string, SubtitleSourceLoader>> = {
  opensubtitles: fromOpenSubtitles,
  assrt: fromAssrt,
  subhd: fromSubhd,
  zimuku: fromZimuku,
  subf2m: fromSubf2m,
};

async function recordProviderIntegrationError(
  context: MediaAutomationContext,
  id: string,
  input: SubtitleSearch,
  error: IntegrationError,
): Promise<number> {
  const defaultDelaySeconds =
    error.kind === "interaction-required" ? WAF_COOLDOWN_MS / 1000 : 60;
  if (error.kind !== "outcome-unknown")
    input.assrtLookupInvocation?.signal.throwIfAborted();
  await context.db.mediaProvider.update({
    where: { id },
    data: { lastError: error.kind },
  });
  return error.retryAfterSeconds ?? defaultDelaySeconds;
}

/** Provider quotas and leases are shared by every edition and subtitle consumer. */
export async function withProvider(
  context: MediaAutomationContext,
  id: string,
  input: SubtitleSearch,
  source: SubtitleSourceLoader,
): Promise<SubtitleLookup | SubtitleDeferral | ProviderRejection> {
  const provider = await context.db.mediaProvider.findUniqueOrThrow({
    where: { id },
  });
  const policy = z
    .object({
      minimumIntervalSeconds: z.number().int().min(1).max(3600).default(30),
      dailyDownloadLimit: z.number().int().min(1).max(1000).default(10),
    })
    .parse(provider.configuration);
  const now = new Date();
  await context.db.providerLease.createMany({
    data: [{ providerId: id, nextAllowedAt: now }],
    skipDuplicates: true,
  });
  const ownerId = crypto.randomUUID();
  const claim = await context.db.providerLease.updateMany({
    where: {
      providerId: id,
      nextAllowedAt: { lte: now },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    data: { ownerId, leaseUntil: new Date(now.getTime() + 300_000) },
  });
  if (claim.count !== 1)
    return subtitleDeferral(context, id, policy.dailyDownloadLimit);
  let delay = policy.minimumIntervalSeconds;
  try {
    if (
      tracksDailyDownloadLimit(id) &&
      (await subtitleDownloadCount(context, id, now)) >=
        policy.dailyDownloadLimit
    )
      throw new IntegrationError(id, "rate-limited");
    const lookup =
      id === "assrt"
        ? ({
            ...input,
            setAssrtLookupDelay: (seconds: number) => {
              delay = Math.max(delay, seconds);
            },
          } satisfies AssrtSubtitleSearch)
        : input;
    const result = await source(context, lookup);
    if (provider.lastError !== null)
      await context.db.mediaProvider.update({
        where: { id },
        data: { lastError: null },
      });
    return result;
  } catch (error) {
    if (error instanceof SubtitleCandidateRejectedError)
      return { rejected: true, reason: error.reason, details: error.details };
    if (error instanceof IntegrationError)
      delay = Math.max(
        delay,
        await recordProviderIntegrationError(context, id, input, error),
      );
    throw error;
  } finally {
    await context.db.providerLease.updateMany({
      where: { providerId: id, ownerId },
      data: {
        ownerId: null,
        leaseUntil: null,
        nextAllowedAt: new Date(Date.now() + delay * 1000),
      },
    });
  }
}

export function validateProviderSubtitle(
  source: SubtitleSource,
  simplified: boolean,
) {
  try {
    return validateSubtitle({
      bytes: source.bytes,
      filename: source.filename,
      provenanceText: source.description,
      requireSimplified: simplified,
      ...(source.declaredEncoding === undefined
        ? {}
        : { declaredEncoding: source.declaredEncoding }),
    });
  } catch (error) {
    // This pure parser processes untrusted provider content; errors describe invalid subtitle input.
    if (error instanceof Error) return null;
    throw error;
  }
}

type LookupResult = Awaited<
  ReturnType<MediaNetworkActivities["findMediaSubtitles"]>
>;

function selectProviders(
  providers: { id: string }[],
  sources: Readonly<Record<string, SubtitleSourceLoader>>,
  query: SubtitleSearch,
) {
  const eligible: { id: string; source: SubtitleSourceLoader }[] = [];
  let reason: string | null =
    providers.length === 0 ? "subtitle_providers_not_configured" : null;
  for (const id of ["opensubtitles", "assrt", "subhd", "zimuku", "subf2m"]) {
    const source = sources[id];
    if (
      source === undefined ||
      !providers.some((provider) => provider.id === id)
    )
      continue;
    // Injected loaders can support additional languages and target metadata.
    const support =
      source === defaultSources[id]
        ? subtitleTargetSupport(id, query)
        : "supported";
    if (support === "supported") eligible.push({ id, source });
    if (support === "unsupported-target") reason = support;
  }
  return { eligible, reason: eligible.length === 0 ? reason : null };
}

function waitingResult(
  deferrals: SubtitleDeferral[],
  failure: string | null,
  eligibleCount: number,
): LookupResult {
  const delays: number[] = [];
  for (const deferral of deferrals) {
    if (deferral.admission === "rate-limited")
      return { status: "waiting", subtitleId: null, reason: "rate-limited" };
    delays.push(deferral.retryAfterSeconds);
  }
  // Even one real search (including a miss) rules out a local admission retry.
  if (failure === null && delays.length > 0 && delays.length === eligibleCount)
    return {
      status: "waiting",
      subtitleId: null,
      reason: "subtitle_provider_busy",
      retryAfterSeconds: Math.min(...delays),
    };
  return {
    status: "waiting",
    subtitleId: null,
    reason: failure ?? "matching_subtitles_not_found",
  };
}

type PersistHandler = (
  source: SubtitleSource,
  providerId: string,
) => Promise<LookupResult>;
type SearchHandlers =
  | PersistHandler
  | {
      persist: PersistHandler;
      onRejected?: (input: {
        providerId: string;
        reason: string;
        filename?: string;
        description?: string;
      }) => Promise<void>;
    };

type ProviderStep =
  | { kind: "done"; result: LookupResult }
  | { kind: "defer"; deferral: SubtitleDeferral }
  | { kind: "continue"; failure: string | null };

async function runProviderStep(input: {
  context: MediaAutomationContext;
  id: string;
  source: SubtitleSourceLoader;
  query: SubtitleSearch;
  persist: PersistHandler;
  onRejected:
    | ((input: {
        providerId: string;
        reason: string;
        filename?: string;
        description?: string;
      }) => Promise<void>)
    | undefined;
}): Promise<ProviderStep> {
  const { context, id, source, query, persist, onRejected } = input;
  try {
    const result = await withProvider(context, id, query, source);
    if (result === null) return { kind: "continue", failure: null };
    if ("admission" in result) return { kind: "defer", deferral: result };
    if ("rejected" in result) {
      await onRejected?.({
        providerId: id,
        reason: result.reason,
        ...result.details,
      });
      return { kind: "continue", failure: result.reason };
    }
    const outcome = await subtitleProviderResult(
      result,
      (candidate, providerId) =>
        persist(scoredSubtitleSourceV1(candidate, query), providerId),
      id,
    );
    return outcome.status === "waiting" &&
      outcome.reason !== "subtitle_browser_pending"
      ? { kind: "continue", failure: outcome.reason }
      : { kind: "done", result: outcome };
  } catch (error) {
    if (!(error instanceof IntegrationError)) throw error;
    if (error.kind === "outcome-unknown")
      return {
        kind: "done",
        result: {
          status: "blocked",
          subtitleId: null,
          reason: "subtitle_download_outcome_unknown",
        },
      };
    query.assrtLookupInvocation?.signal.throwIfAborted();
    return { kind: "continue", failure: error.kind };
  }
}

/** Shared adapters, provider ordering, quota handling and uncertain-download behavior. */
export async function searchSubtitleProviders(
  context: MediaAutomationContext,
  query: SubtitleSearch,
  sources: Readonly<Record<string, SubtitleSourceLoader>>,
  handlers: SearchHandlers,
): Promise<LookupResult> {
  const persist = typeof handlers === "function" ? handlers : handlers.persist;
  const onRejected =
    typeof handlers === "function" ? undefined : handlers.onRejected;
  const cancellation = query.assrtLookupInvocation?.signal;
  const currentQuery = await subtitleSearchExclusionsV1(context, query);
  const providers = await context.db.mediaProvider.findMany({
    where: { id: { in: Object.keys(sources) }, enabled: true },
    select: { id: true },
  });
  const { eligible, reason } = selectProviders(
    providers,
    sources,
    currentQuery,
  );
  const deferrals: SubtitleDeferral[] = [];
  let failure = reason;
  cancellation?.throwIfAborted();
  for (const { id, source } of eligible) {
    cancellation?.throwIfAborted();
    const step = await runProviderStep({
      context,
      id,
      source,
      query: currentQuery,
      persist,
      onRejected,
    });
    if (step.kind === "done") return step.result;
    if (step.kind === "defer") deferrals.push(step.deferral);
    else if (step.failure !== null) failure = step.failure;
  }
  return waitingResult(deferrals, failure, eligible.length);
}

function subtitleProviderResult(
  result: Exclude<SubtitleLookup, null>,
  persist: (
    source: SubtitleSource,
    providerId: string,
  ) => Promise<LookupResult>,
  providerId: string,
): Promise<LookupResult> {
  return "pending" in result
    ? Promise.resolve({
        status: "waiting",
        subtitleId: null,
        reason: "subtitle_browser_pending",
      })
    : persist(result, providerId);
}
