import type { FacetByKey, FacetKey } from "@shepherdjerred/ops-model/facets.ts";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderWithRouter } from "@shepherdjerred/console-client/testing";

import { opsKeys } from "#client/ops/ops-api.ts";
import type { OpsFacetResponse } from "#shared/ops-schema";
import { InstantTextSchema } from "#shared/time";
import { FIXTURE_OPS_FACETS } from "#test-fixtures/ops-facets";

const GENERATED_AT = InstantTextSchema.parse("2026-11-21T22:30:00Z");
const RECEIVED_AT = InstantTextSchema.parse("2026-11-21T22:30:05Z");

export function requireFixtureFacet<K extends FacetKey>(key: K): FacetByKey[K] {
  const fixtures: { readonly [P in FacetKey]?: FacetByKey[P] | undefined } =
    FIXTURE_OPS_FACETS;
  const facet = fixtures[key];
  if (facet === undefined) {
    throw new Error(`FIXTURE_OPS_FACETS.${key} is missing`);
  }
  return facet;
}

/** Monorepo facet with every weighted provider in cooldown until 19:45 UTC. */
export function cooldownMonorepoFacet(
  monorepo: FacetByKey["monorepo"],
): FacetByKey["monorepo"] {
  const codeReview = monorepo.codeReview;
  if (codeReview === undefined) {
    throw new Error("fixture monorepo facet has no codeReview");
  }
  return {
    ...monorepo,
    codeReview: {
      ...codeReview,
      readyProvidersCount: 0,
      coolingDownProvidersCount: 2,
      providers: codeReview.providers.map((p) =>
        p.configuredWeight > 0
          ? {
              ...p,
              status: "cooldown",
              cooldownUntil: "2026-11-26T19:45:00Z",
            }
          : p,
      ),
    },
  };
}

/** Monorepo facet whose coordinator was never observed. */
export function unavailableMonorepoFacet(
  monorepo: FacetByKey["monorepo"],
): FacetByKey["monorepo"] {
  const codeReview = monorepo.codeReview;
  if (codeReview === undefined) {
    throw new Error("fixture monorepo facet has no codeReview");
  }
  return {
    ...monorepo,
    codeReview: {
      ...codeReview,
      coordinatorObserved: false,
      coordinatorRunning: false,
      coordinatorProcessedCount: 0,
      readyProvidersCount: 0,
      coolingDownProvidersCount: 0,
      providers: codeReview.providers.map((p) =>
        p.configuredWeight > 0 ? { ...p, status: "unknown" } : p,
      ),
    },
  };
}

export function renderSeededFacetRoute<K extends FacetKey>(options: {
  readonly key: K;
  readonly url: string;
  readonly data: FacetByKey[K] | null;
  readonly stale?: boolean;
  readonly children: ReactNode;
  /** Other queries the page reads. */
  readonly seed?: (queryClient: QueryClient) => void;
}): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const envelope: OpsFacetResponse<K> = {
    key: options.key,
    generatedAt: GENERATED_AT,
    receivedAt: RECEIVED_AT,
    stale: options.stale ?? false,
    data: options.data,
  };
  queryClient.setQueryData(opsKeys.facet(options.key), envelope);

  options.seed?.(queryClient);

  return renderWithRouter(options.children, { url: options.url, queryClient });
}
