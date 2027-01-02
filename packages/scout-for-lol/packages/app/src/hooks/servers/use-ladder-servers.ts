import { useQuery } from "@tanstack/react-query";
import { STATUS_READ } from "#src/lib/query/retry-read.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** Servers with a community page this viewer can open. */
export function useLadderServers(): ReadonlySet<string> {
  const trpc = useTRPC();
  const status = useQuery(
    trpc.consumerPlayer.status.queryOptions(undefined, STATUS_READ),
  );
  // The list refuses someone with no shared server, so it waits for the probe
  // that answers the same question without an error.
  const shared = useQuery(
    trpc.consumerGuild.list.queryOptions(undefined, {
      enabled: status.data?.state === "available",
      staleTime: STALE_TIME_SLOW_LIST,
      ...STATUS_READ,
    }),
  );
  return new Set(shared.data?.map((guild) => guild.id));
}
