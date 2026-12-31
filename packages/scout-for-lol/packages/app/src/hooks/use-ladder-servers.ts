import { useQuery } from "@tanstack/react-query";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** Servers with a community page this viewer can open. */
export function useLadderServers(): ReadonlySet<string> {
  const trpc = useTRPC();
  const status = useQuery(
    trpc.consumerPlayer.status.queryOptions(undefined, { retry: 2 }),
  );
  // The list refuses someone with no shared server, so it waits for the probe
  // that answers the same question without an error.
  const shared = useQuery(
    trpc.consumerGuild.list.queryOptions(undefined, {
      enabled: status.data?.state === "available",
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  return new Set(shared.data?.map((guild) => guild.id));
}
