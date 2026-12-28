import { useQuery } from "@tanstack/react-query";
import { trpcClient } from "#client/trpc.ts";
export function useHubGraphsEnabled(): boolean {
  return (
    useQuery({
      queryKey: ["hub", "graphs"],
      queryFn: ({ signal }) =>
        trpcClient.ops.hubGraphs.query(undefined, { signal }),
      staleTime: 30_000,
      refetchInterval: 60_000,
      retry: false,
    }).data ?? true
  );
}
