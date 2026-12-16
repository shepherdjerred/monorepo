import { assembleSnapshot } from "@shepherdjerred/ops-model/assemble.ts";
import {
  DigestRunResponseSchema,
  type DigestKind,
  type DigestRunResponse,
} from "@shepherdjerred/ops-model/digest.ts";
import {
  FACET_KEYS,
  OpsFacetsSchema,
  type OpsFacets,
} from "@shepherdjerred/ops-model/facets.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import {
  SourceIdSchema,
  SourceStatusSchema,
  SignalSchema,
  MetricSchema,
  SectionIdSchema,
  ChangeEventSchema,
  type SourceInputId,
  OpsIngestSchema,
  SOURCE_IDS,
  canOmitSource,
  type ChangeEventInput,
  type OpsIngest,
  type SignalInput,
  type SourceId,
  type SourceStatus,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { createHubTrpcClient, type HubTrpcFetch } from "#lib/hub-client.ts";
import {
  opsSnapshotPublishedTimestampSeconds,
  opsSnapshotSourceLastSuccessTimestampSeconds,
} from "#observability/metrics-ops.ts";
import { redactSecrets } from "#shared/redact.ts";
import {
  truncate,
  type OpsSourceResult,
  type SectionMetric,
} from "./ops-types.ts";

/** How one source's collection ended, as the workflow observed it. */
export type OpsCollectorOutcome =
  | { source: SourceInputId; ok: true; result: OpsSourceResult }
  | { source: SourceInputId; ok: false; error: string };

export type OpsPublishSummary = {
  generatedAt: string;
  severity: Severity;
  summary: string;
  failedSources: SourceId[];
  signals: number;
  changes: number;
};

/** POSTs a JSON body with a bearer token; injectable for tests. */
export type OpsPoster = (input: {
  url: string;
  token: string;
  body: unknown;
  responseType?: "json";
}) => Promise<unknown>;

export const postJson: OpsPoster = async ({
  url,
  token,
  body,
  responseType,
}) => {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const text = await response.text();
    const detail = truncate(text.trim(), 300);
    throw new Error(
      `POST ${new URL(url).pathname} returned HTTP ${String(response.status)}${detail === "" ? "" : `: ${detail}`}`,
    );
  }
  if (responseType === "json") return await response.json();
  await response.body?.cancel();
  return;
};

/** A failure reason safe to store in a snapshot: bounded and secret-free. */
export function redactFailure(
  message: string,
  secrets: readonly (string | undefined)[],
): string {
  return truncate(
    redactSecrets(message, secrets).replaceAll(/\s+/gu, " "),
    300,
  );
}

/** Keep the first of each `(source, externalId)` pair. */
export function dedupeChanges(
  changes: readonly ChangeEventInput[],
): ChangeEventInput[] {
  const seen = new Set<string>();
  return changes.filter((change) => {
    const key = `${change.source}\u{0}${change.externalId}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** Failure reason for a source the running workflow build does not collect. */
export const SOURCE_NOT_COLLECTED = "not collected by this workflow build";

/**
 * Required sources this workflow build did not report, as failures.
 *
 * Activities deploy with every release, but the workflow code is pinned to
 * the current Worker Deployment version. A newly declared source is
 * therefore absent until that version advances; it is reported as a failed
 * source (the section renders `unknown` and alerts) rather than blocking
 * every snapshot.
 */
function uncollectedSources(
  outcomes: readonly OpsCollectorOutcome[],
): OpsCollectorOutcome[] {
  const reported = new Set(outcomes.map((outcome) => outcome.source));
  return SOURCE_IDS.filter(
    (source) => !reported.has(source) && !canOmitSource(source),
  ).map((source) => ({ source, ok: false, error: SOURCE_NOT_COLLECTED }));
}

/** Merge partial facet objects without clobbering sibling keys with `undefined`. */
export function mergeOpsFacets(
  base: OpsFacets,
  addition: Partial<OpsFacets> | undefined,
): OpsFacets {
  if (addition === undefined) {
    return base;
  }
  const next: OpsFacets = { ...base };
  for (const key of FACET_KEYS) {
    const incoming = addition[key];
    if (incoming === undefined) {
      continue;
    }
    if (key === "cluster" && next.cluster !== undefined) {
      next.cluster = { ...next.cluster, ...addition.cluster };
    } else if (key === "observability" && next.observability !== undefined) {
      next.observability = { ...next.observability, ...addition.observability };
    } else {
      Object.assign(next, { [key]: incoming });
    }
  }
  return next;
}

function normalizeCollectorOutcome(outcome: OpsCollectorOutcome) {
  const source = SourceIdSchema.parse(outcome.source);
  if (!outcome.ok) {
    return { ...outcome, source };
  }
  const facets =
    outcome.result.facets === undefined
      ? undefined
      : OpsFacetsSchema.parse(outcome.result.facets);
  return {
    ...outcome,
    source,
    result: {
      status: SourceStatusSchema.parse(outcome.result.status),
      signals: outcome.result.signals.map((signal) =>
        SignalSchema.parse(signal),
      ),
      metrics: outcome.result.metrics.map((metric) =>
        MetricSchema.extend({ section: SectionIdSchema }).parse(metric),
      ),
      changes: outcome.result.changes.map((change) =>
        ChangeEventSchema.parse(change),
      ),
      ...(facets === undefined ? {} : { facets }),
    },
  };
}

/**
 * Turn per-source outcomes into a validated ingest payload. A doubled source
 * is a broken workflow contract and throws; an unreported one becomes a
 * failed source (see `uncollectedSources`).
 */
export function buildOpsIngest(input: {
  outcomes: readonly OpsCollectorOutcome[];
  now: Date;
  lastSuccess: ReadonlyMap<SourceId, string>;
  secrets: readonly (string | undefined)[];
  extraFacets?: Partial<OpsFacets>;
}): OpsIngest {
  const normalized = input.outcomes.map((outcome) =>
    normalizeCollectorOutcome(outcome),
  );
  const reported = normalized.map((outcome) => outcome.source);
  const duplicated = reported.filter(
    (source, index) => reported.indexOf(source) !== index,
  );
  if (duplicated.length > 0) {
    throw new Error(
      `Ops snapshot outcomes must report each source once; duplicated ${[...new Set(duplicated)].join(", ")}`,
    );
  }
  const outcomes = [...normalized, ...uncollectedSources(normalized)];
  const observedAt = input.now.toISOString();
  const statuses: SourceStatus[] = [];
  const signals: SignalInput[] = [];
  const metrics: SectionMetric[] = [];
  const changes: ChangeEventInput[] = [];
  let facets: OpsFacets = {};
  for (const outcome of outcomes) {
    if (outcome.ok) {
      statuses.push({
        ...outcome.result.status,
        lastSuccessAt: outcome.result.status.observedAt,
      });
      signals.push(...outcome.result.signals);
      metrics.push(...outcome.result.metrics);
      changes.push(...outcome.result.changes);
      facets = mergeOpsFacets(facets, outcome.result.facets);
      continue;
    }
    const source = SourceIdSchema.parse(outcome.source);
    const lastSuccessAt = input.lastSuccess.get(source);
    statuses.push({
      source,
      ok: false,
      observedAt,
      durationMs: 0,
      error: redactFailure(outcome.error, input.secrets),
      ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
    });
  }
  if (input.extraFacets !== undefined) {
    facets = mergeOpsFacets(facets, OpsFacetsSchema.parse(input.extraFacets));
  }
  const snapshot = assembleSnapshot({
    generatedAt: input.now,
    sources: statuses,
    signals,
    metrics,
  });
  const hasFacets = FACET_KEYS.some((key) => facets[key] !== undefined);
  return OpsIngestSchema.parse({
    snapshot,
    changes: dedupeChanges(changes),
    ...(hasFacets ? { facets } : {}),
  });
}

/** Record successful sources so later failures can report their last success. */
export function recordSourceSuccesses(
  outcomes: readonly OpsCollectorOutcome[],
  lastSuccess: Map<SourceId, string>,
): void {
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      continue;
    }
    const observedAt = outcome.result.status.observedAt;
    const source = SourceIdSchema.parse(outcome.source);
    lastSuccess.set(source, observedAt);
    opsSnapshotSourceLastSuccessTimestampSeconds.set(
      { source },
      Math.floor(Date.parse(observedAt) / 1000),
    );
  }
}

export async function publishOpsIngest(input: {
  ingest: OpsIngest;
  dashboardUrl: string;
  token: string;
  fetchImpl?: HubTrpcFetch;
}): Promise<OpsPublishSummary> {
  const client = createHubTrpcClient({
    baseUrl: input.dashboardUrl,
    token: input.token,
    timeoutMs: 20_000,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
  });
  await client.ops.ingestSnapshot.mutate(input.ingest);
  const { snapshot, changes } = input.ingest;
  opsSnapshotPublishedTimestampSeconds.set(
    Math.floor(Date.parse(snapshot.generatedAt) / 1000),
  );
  return {
    generatedAt: snapshot.generatedAt,
    severity: snapshot.severity,
    summary: snapshot.summary,
    failedSources: snapshot.sources
      .filter((status) => !status.ok)
      .map((status) => status.source),
    signals: snapshot.sections.reduce(
      (total, section) => total + section.signals.length,
      0,
    ),
    changes: changes.length,
  };
}

export async function triggerDigest(input: {
  kind: DigestKind;
  dashboardUrl: string;
  token: string;
  fetchImpl?: HubTrpcFetch;
}): Promise<DigestRunResponse> {
  const client = createHubTrpcClient({
    baseUrl: input.dashboardUrl,
    token: input.token,
    timeoutMs: 20_000,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
  });
  const result = DigestRunResponseSchema.parse(
    await client.ops.triggerDigest.mutate({ kind: input.kind }),
  );
  if (result.kind !== input.kind) {
    throw new Error("Digest response kind does not match the requested kind");
  }
  return result;
}
