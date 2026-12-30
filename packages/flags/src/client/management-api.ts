import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { deploymentIdOf } from "@shepherdjerred/flags/client/api.ts";
import {
  useTRPC,
  type FlagsExceptions,
  type FlagsHistoryPage,
  type FlagsMetadata,
  type FlagsUsage,
} from "@shepherdjerred/flags/client/trpc.ts";

/*
 * The management-only views (`README.md`, Audit and Usage): a flag's history,
 * a deployment's inventory metadata, the archive of retired flags and where
 * flags are read.
 */

export type HistoryEntry = FlagsHistoryPage["entries"][number];
export type FlagMetadata = FlagsMetadata["flags"][number];
export type ReadSite = FlagsUsage["static"]["flags"][string][number];
export type FlagExceptionItem = FlagsExceptions["items"][number];

/** How often an open page re-reads consumer liveness. */
export const USAGE_REFRESH_MS = 60_000;

/** Entries per history page; "Load older" fetches the next page. */
export const HISTORY_PAGE_SIZE = 20;

/** Inventory metadata, added time and last change for a deployment's keys. */
export function useFlagMetadata(catalog: string, stage: string) {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.deployments.metadata.queryOptions({
      deployment: deploymentIdOf(catalog, stage),
    }),
    placeholderData: keepPreviousData,
  });
}

/**
 * One key's audit history, newest first, a page at a time. The key need not
 * be live: a retired flag's history is still served.
 */
export function useFlagHistory(catalog: string, stage: string, key: string) {
  const trpc = useTRPC();
  return useInfiniteQuery(
    trpc.flags.history.infiniteQueryOptions(
      {
        deployment: deploymentIdOf(catalog, stage),
        key,
        limit: HISTORY_PAGE_SIZE,
      },
      { getNextPageParam: (last) => last.nextBefore ?? undefined },
    ),
  );
}

/**
 * Where each key is read (the static index) and when consumers last fetched
 * each deployment since the server started.
 */
export function useUsage() {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.usage.queryOptions(),
    refetchInterval: USAGE_REFRESH_MS,
  });
}

/** Retired flags per deployment. */
export function useArchive() {
  const trpc = useTRPC();
  return useQuery(trpc.archive.queryOptions());
}

/** Declared default-off and targeted exceptions across every active deployment. */
export function useFlagExceptions() {
  const trpc = useTRPC();
  return useQuery(trpc.exceptions.queryOptions());
}

/** Read-time Tracker & Incidents backlinks for entity refs linked to a flag. */
export function useFlagMentions(catalog: string, stage: string, key: string) {
  const trpc = useTRPC();
  return useQuery(
    trpc.flags.mentions.queryOptions({
      deployment: deploymentIdOf(catalog, stage),
      key,
    }),
  );
}

/**
 * Refetches a key's history and its deployment's metadata, for after a write
 * (or a conflict, which means someone else wrote) changes them.
 */
export function useRefreshFlagAudit(
  catalog: string,
  stage: string,
  key: string,
): () => void {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const deployment = deploymentIdOf(catalog, stage);
  return () => {
    void queryClient.invalidateQueries(
      trpc.flags.history.infiniteQueryFilter({ deployment, key }),
    );
    void queryClient.invalidateQueries(
      trpc.deployments.metadata.queryFilter({ deployment }),
    );
    void queryClient.invalidateQueries(trpc.exceptions.queryFilter());
  };
}
