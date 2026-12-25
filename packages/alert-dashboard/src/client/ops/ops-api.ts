import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { z } from "zod";
import type { DigestKind } from "@shepherdjerred/ops-model/digest.ts";
import {
  FACET_SCHEMAS,
  type FacetByKey,
  type FacetKey,
} from "@shepherdjerred/ops-model/facets.ts";

import { trpcClient, useTRPC } from "#client/trpc.ts";
import type {
  CursorResponse,
  OpsError,
  OpsFacetResponse,
  SeriesPresetId,
  SeriesRange,
} from "#shared/ops-schema";

const FACET_SCHEMA_BY_KEY: {
  readonly [K in FacetKey]: z.ZodType<FacetByKey[K]>;
} = FACET_SCHEMAS;

const TrpcOpsErrorDataSchema = z.object({
  code: z.string().optional(),
  opsCode: z.string().optional(),
});

/** A typed failure from the ops API, carrying its machine-readable code. */
export class OpsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: OpsError["code"] | "http_error",
    message: string,
  ) {
    super(message);
    this.name = "OpsApiError";
  }
}

function trpcOpsErrorData(error: unknown) {
  if (!(error instanceof TRPCClientError)) return;
  const data: unknown = error.data;
  return TrpcOpsErrorDataSchema.safeParse(data).data;
}

export function isSnapshotUnavailable(error: unknown): boolean {
  if (error instanceof OpsApiError && error.code === "snapshot_unavailable") {
    return true;
  }
  const data = trpcOpsErrorData(error);
  return (
    data?.opsCode === "snapshot_unavailable" ||
    data?.code === "SERVICE_UNAVAILABLE"
  );
}

export function isServiceNotFound(error: unknown): boolean {
  if (error instanceof OpsApiError && error.code === "service_not_found") {
    return true;
  }
  const data = trpcOpsErrorData(error);
  return data?.opsCode === "service_not_found" || data?.code === "NOT_FOUND";
}

const REFRESH_MS = 60_000;

export const opsKeys = {
  all: ["ops"] as const,
  snapshot: () => [...opsKeys.all, "snapshot"] as const,
  facets: () => [...opsKeys.all, "facets"] as const,
  facet: <K extends FacetKey>(key: K) =>
    [...opsKeys.all, "facets", key] as const,
};

export function snapshotQuery() {
  return queryOptions({
    queryKey: opsKeys.snapshot(),
    queryFn: ({ signal }) =>
      trpcClient.ops.snapshot.query(
        { consumer: "web", includeExperiments: true },
        { signal },
      ),
    refetchInterval: REFRESH_MS,
  });
}

export function facetsQuery() {
  return queryOptions({
    queryKey: opsKeys.facets(),
    queryFn: ({ signal }) => trpcClient.ops.facets.query(undefined, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function facetQuery<K extends FacetKey>(key: K) {
  return queryOptions({
    queryKey: opsKeys.facet(key),
    queryFn: async ({ signal }): Promise<OpsFacetResponse<K>> => {
      const response = await trpcClient.ops.facet.query({ key }, { signal });
      return {
        key,
        generatedAt: response.generatedAt,
        receivedAt: response.receivedAt,
        stale: response.stale,
        data:
          response.data === null
            ? null
            : FACET_SCHEMA_BY_KEY[key].parse(response.data),
      };
    },
    refetchInterval: REFRESH_MS,
  });
}

export function renovateViewQuery() {
  return queryOptions({
    queryKey: [...opsKeys.all, "renovate-view"] as const,
    queryFn: ({ signal }) =>
      trpcClient.ops.renovateView.query(undefined, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function serviceQuery(id: string) {
  return queryOptions({
    queryKey: [...opsKeys.all, "service", id] as const,
    queryFn: ({ signal }) =>
      trpcClient.ops.serviceDetail.query({ id }, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function ciDashboardQuery() {
  return queryOptions({
    queryKey: [...opsKeys.all, "ci"] as const,
    queryFn: ({ signal }) => trpcClient.ci.get.query(undefined, { signal }),
    staleTime: 30_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

export function seriesQuery(
  preset: SeriesPresetId,
  range: SeriesRange,
  target?: string,
) {
  return queryOptions({
    queryKey:
      target === undefined
        ? ([...opsKeys.all, "series", preset, range] as const)
        : ([...opsKeys.all, "series", preset, range, target] as const),
    queryFn: ({ signal }) =>
      trpcClient.ops.series.query(
        {
          preset,
          range,
          ...(target === undefined ? {} : { target }),
        },
        { signal },
      ),
    staleTime: REFRESH_MS,
    refetchInterval: 5 * REFRESH_MS,
  });
}

export function reviewQuery(kind: DigestKind) {
  return queryOptions({
    queryKey: [...opsKeys.all, "review", kind] as const,
    queryFn: ({ signal }) => trpcClient.ops.review.query({ kind }, { signal }),
    refetchInterval: 5 * REFRESH_MS,
  });
}

/** "Mark all seen": the web cursor becomes exactly the given signal ids. */
export function useMarkSeen() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const mutation = useMutation(
    trpc.ops.putCursor.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: opsKeys.snapshot() }),
    }),
  );
  return {
    ...mutation,
    mutate: (seenSignalIds: readonly string[]): void => {
      mutation.mutate({ consumer: "web", seenSignalIds: [...seenSignalIds] });
    },
    mutateAsync: (seenSignalIds: readonly string[]): Promise<CursorResponse> =>
      mutation.mutateAsync({
        consumer: "web",
        seenSignalIds: [...seenSignalIds],
      }),
  };
}
