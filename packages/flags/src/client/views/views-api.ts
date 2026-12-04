import { useQueries, useQuery } from "@tanstack/react-query";
import { useTRPC } from "@shepherdjerred/flags/client/trpc.ts";

/** Every deployment compared with the repository inventory. */
export function useDrift() {
  const trpc = useTRPC();
  return useQuery(trpc.diff.queryOptions());
}

/**
 * Several deployments' documents under `useDocument`'s keys, so a document
 * one view loaded is not fetched again by another. Nothing loads until
 * `enabled`.
 */
export function useDocuments(ids: readonly string[], enabled = true) {
  const trpc = useTRPC();
  return useQueries({
    queries: ids.map((id) => ({
      ...trpc.deployments.get.queryOptions({ deployment: id }),
      enabled,
    })),
  });
}
