import { gunzipSync, gzipSync } from "node:zlib";
import { RenovateFacetSchema } from "@shepherdjerred/ops-model/facets.ts";
import type { OpsCollectorOutcome } from "#activities/ops/ops-publish.ts";
import type { OpsSourceResult } from "#activities/ops/ops-types.ts";

type PackedRenovateOutcome = {
  source: "renovate";
  ok: true;
  result: OpsSourceResult;
  renovateFacetGzip: string;
};

export type OpsSnapshotTransportOutcome =
  | OpsCollectorOutcome
  | PackedRenovateOutcome;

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

export function unpackRenovateOutcome(
  outcome: OpsSnapshotTransportOutcome,
): OpsCollectorOutcome {
  if (!("renovateFacetGzip" in outcome)) return outcome;
  const json = gunzipSync(Buffer.from(outcome.renovateFacetGzip, "base64"), {
    maxOutputLength: 16 * 1024 * 1024,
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
