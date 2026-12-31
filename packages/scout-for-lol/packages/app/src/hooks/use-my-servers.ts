import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { needsDiscord } from "#src/lib/query/access-refusal.ts";
import { STATUS_READ } from "#src/lib/query/retry-read.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  type MyServer,
  mergeServers,
  sharesNoServer,
} from "#src/lib/server/my-servers.ts";
import { isServerGone } from "#src/lib/server/server-errors.ts";

export type MyServers = {
  /** Whatever is known so far; a slow or failed list never empties the rest. */
  servers: readonly MyServer[];
  loading: boolean;
  failed: boolean;
  /** Scout is sure this person shares no server, and lets them in anyway. */
  none: boolean;
  retry: () => void;
};

/** Someone with no Discord manages no server, and asking again won't help. */
function isListFailure(error: unknown): boolean {
  return error !== null && !needsDiscord(error);
}

/**
 * The servers this person shares with Scout, and what each one's page may link
 * to. Every answer comes from a probe the server already gates.
 */
export function useMyServers(): MyServers {
  const trpc = useTRPC();
  const profiles = useQuery(
    trpc.consumerPlayer.status.queryOptions(undefined, STATUS_READ),
  );
  // The list refuses someone with no shared server, so it waits for the probe
  // that answers the same question without an error.
  const hasShared = profiles.data?.state === "available";
  const shared = useQuery(
    trpc.consumerGuild.list.queryOptions(undefined, {
      enabled: hasShared,
      staleTime: STALE_TIME_SLOW_LIST,
      ...STATUS_READ,
    }),
  );
  const manageable = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const halls = useQuery(trpc.hall.status.queryOptions(undefined, STATUS_READ));
  const duels = useQuery(trpc.duel.status.queryOptions(undefined, STATUS_READ));
  const dares = useQuery(
    trpc.dares.status.queryOptions(undefined, STATUS_READ),
  );

  const servers = useMemo(
    () =>
      mergeServers({
        shared:
          hasShared && !isServerGone(shared.error) ? (shared.data ?? []) : [],
        manageable: manageable.data ?? [],
        halls: halls.data?.state === "available" ? halls.data.guilds : [],
        duels: duels.data?.state === "available" ? duels.data.guilds : [],
        dares: dares.data?.state === "available" ? dares.data.guilds : [],
      }),
    [
      hasShared,
      shared.data,
      shared.error,
      manageable.data,
      halls.data,
      duels.data,
      dares.data,
    ],
  );

  const failures = [
    profiles.isError && profiles.data === undefined ? profiles : undefined,
    shared.isError && shared.data === undefined && !isServerGone(shared.error)
      ? shared
      : undefined,
    manageable.data === undefined && isListFailure(manageable.error)
      ? manageable
      : undefined,
  ].filter((query) => query !== undefined);

  const loading =
    profiles.isPending ||
    manageable.isPending ||
    (hasShared && shared.isPending);
  const failed = failures.length > 0;
  return {
    servers,
    loading,
    failed,
    none:
      !loading &&
      !failed &&
      servers.length === 0 &&
      sharesNoServer(profiles.data),
    retry: () => {
      for (const query of failures) void query.refetch();
    },
  };
}
