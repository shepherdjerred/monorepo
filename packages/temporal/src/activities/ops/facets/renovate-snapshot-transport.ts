import { gunzipSync, gzipSync } from "node:zlib";
import {
  OpsFacetsSchema,
  RenovateFacetSchema,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  ChangeEventSchema,
  MetricSchema,
  SectionIdSchema,
  SignalSchema,
  SourceStatusSchema,
  type SourceInputId,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { z } from "zod/v4";
import type {
  OpsCollectorOutcome,
  OpsPublishSummary,
} from "#activities/ops/ops-publish.ts";
import type { OpsSourceResult } from "#activities/ops/ops-types.ts";

const MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

const PackedOpsSourceResultSchema = z.object({
  status: SourceStatusSchema,
  signals: z.array(SignalSchema),
  metrics: z.array(MetricSchema.extend({ section: SectionIdSchema })),
  changes: z.array(ChangeEventSchema),
  facets: OpsFacetsSchema.optional(),
});

type PackedRenovateOutcome = {
  source: "renovate";
  ok: true;
  result: OpsSourceResult;
  renovateFacetGzip: string;
};

export type PackedCollectorOutcome = {
  source: SourceInputId;
  ok: true;
  resultGzip: string;
};

export type OpsSnapshotTransportOutcome =
  | OpsCollectorOutcome
  | PackedRenovateOutcome
  | PackedCollectorOutcome;

/** Compresses any ops collector result with gzip + base64 for Temporal transport. */
export function packCollectorOutcome(
  source: SourceInputId,
  result: OpsSourceResult,
): PackedCollectorOutcome {
  return {
    source,
    ok: true,
    resultGzip: gzipSync(JSON.stringify(result)).toString("base64"),
  };
}

export function packRenovateOutcome(
  result: OpsSourceResult,
): PackedRenovateOutcome {
  const { renovate, ...otherFacets } = result.facets ?? {};
  if (renovate === undefined) {
    throw new Error("The Renovate collector returned no Renovate facet");
  }
  return {
    source: "renovate",
    ok: true,
    result: { ...result, facets: otherFacets },
    renovateFacetGzip: gzipSync(JSON.stringify(renovate)).toString("base64"),
  };
}

/** Unpacks gzip-compressed collector outcomes (generalized or legacy Renovate-only). */
export function unpackCollectorOutcome(
  outcome: OpsSnapshotTransportOutcome,
): OpsCollectorOutcome {
  if ("resultGzip" in outcome) {
    const json = gunzipSync(Buffer.from(outcome.resultGzip, "base64"), {
      maxOutputLength: MAX_DECOMPRESSED_BYTES,
    }).toString("utf8");
    const parsed = PackedOpsSourceResultSchema.parse(JSON.parse(json));
    return {
      source: outcome.source,
      ok: true,
      result: {
        status: parsed.status,
        signals: parsed.signals,
        metrics: parsed.metrics,
        changes: parsed.changes,
        ...(parsed.facets === undefined ? {} : { facets: parsed.facets }),
      },
    };
  }
  if ("renovateFacetGzip" in outcome) {
    const json = gunzipSync(Buffer.from(outcome.renovateFacetGzip, "base64"), {
      maxOutputLength: MAX_DECOMPRESSED_BYTES,
    }).toString("utf8");
    const renovate = RenovateFacetSchema.parse(JSON.parse(json));
    return {
      source: outcome.source,
      ok: true,
      result: {
        ...outcome.result,
        facets: { ...outcome.result.facets, renovate },
      },
    };
  }
  return outcome;
}

export function unpackRenovateOutcome(
  outcome: OpsSnapshotTransportOutcome,
): OpsCollectorOutcome {
  return unpackCollectorOutcome(outcome);
}

export type BaseOpsCollectors = {
  collectOpsAlerts: () => Promise<OpsSourceResult>;
  collectOpsKubernetes: () => Promise<OpsSourceResult>;
  collectOpsArgocd: () => Promise<OpsSourceResult>;
  collectOpsTalos: () => Promise<OpsSourceResult>;
  collectOpsCi: () => Promise<OpsSourceResult>;
  collectOpsGithub: () => Promise<OpsSourceResult>;
  collectOpsRenovate: () => Promise<OpsSourceResult>;
  collectOpsTracker: () => Promise<OpsSourceResult>;
  collectOpsExperiments: () => Promise<OpsSourceResult | null>;
  collectOpsBugsink: () => Promise<OpsSourceResult>;
  collectOpsAnalytics: () => Promise<OpsSourceResult>;
  collectOpsProbes: () => Promise<OpsSourceResult>;
  collectOpsLogs: () => Promise<OpsSourceResult>;
  collectOpsTraces: () => Promise<OpsSourceResult>;
  collectOpsMaintenance: () => Promise<OpsSourceResult>;
  collectOpsTemporal: () => Promise<OpsSourceResult>;
  collectOpsAi: () => Promise<OpsSourceResult>;
};

export function createPackedOpsCollectors(
  base: BaseOpsCollectors,
  assembleAndPublishOpsSnapshot: (input: {
    outcomes: OpsCollectorOutcome[];
  }) => Promise<OpsPublishSummary>,
) {
  return {
    assembleAndPublishPackedOpsSnapshot: (input: {
      outcomes: OpsSnapshotTransportOutcome[];
    }): Promise<OpsPublishSummary> =>
      assembleAndPublishOpsSnapshot({
        outcomes: input.outcomes.map(unpackCollectorOutcome),
      }),
    collectOpsRenovatePacked: async () =>
      packRenovateOutcome(await base.collectOpsRenovate()),
    collectOpsPackedAlerts: async () =>
      packCollectorOutcome("alerts", await base.collectOpsAlerts()),
    collectOpsPackedKubernetes: async () =>
      packCollectorOutcome("kubernetes", await base.collectOpsKubernetes()),
    collectOpsPackedArgocd: async () =>
      packCollectorOutcome("argocd", await base.collectOpsArgocd()),
    collectOpsPackedTalos: async () =>
      packCollectorOutcome("talos", await base.collectOpsTalos()),
    collectOpsPackedCi: async () =>
      packCollectorOutcome("ci", await base.collectOpsCi()),
    collectOpsPackedGithub: async () =>
      packCollectorOutcome("github", await base.collectOpsGithub()),
    collectOpsPackedRenovate: async () =>
      packCollectorOutcome("renovate", await base.collectOpsRenovate()),
    collectOpsPackedTracker: async () =>
      packCollectorOutcome("tracker", await base.collectOpsTracker()),
    collectOpsPackedExperiments:
      async (): Promise<PackedCollectorOutcome | null> => {
        const result = await base.collectOpsExperiments();
        return result === null
          ? null
          : packCollectorOutcome("experiments", result);
      },
    collectOpsPackedBugsink: async () =>
      packCollectorOutcome("bugsink", await base.collectOpsBugsink()),
    collectOpsPackedAnalytics: async () =>
      packCollectorOutcome("analytics", await base.collectOpsAnalytics()),
    collectOpsPackedProbes: async () =>
      packCollectorOutcome("probes", await base.collectOpsProbes()),
    collectOpsPackedLogs: async () =>
      packCollectorOutcome("logs", await base.collectOpsLogs()),
    collectOpsPackedTraces: async () =>
      packCollectorOutcome("traces", await base.collectOpsTraces()),
    collectOpsPackedMaintenance: async () =>
      packCollectorOutcome("maintenance", await base.collectOpsMaintenance()),
    collectOpsPackedTemporal: async () =>
      packCollectorOutcome("temporal", await base.collectOpsTemporal()),
    collectOpsPackedAi: async () =>
      packCollectorOutcome("ai", await base.collectOpsAi()),
  };
}
