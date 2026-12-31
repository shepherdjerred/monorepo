import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { type MyServer, mergeServers } from "#src/lib/server/my-servers.ts";
import { isServerGone } from "#src/lib/server/server-errors.ts";

export type MyServers = {
  /** Whatever is known so far; a slow or failed list never empties the rest. */
  servers: readonly MyServer[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
};

/**
 * The servers this person shares with Scout, and what each one's page may link
 * to. Every answer comes from a probe the server already gates.
 */
export function useMyServers(): MyServers {
  const trpc = useTRPC();
  const profiles = useQuery(
    trpc.consumerPlayer.status.queryOptions(undefined, { retry: 2 }),
  );
  // The list refuses someone with no shared server, so it waits for the probe
  // that answers the same question without an error.
  const hasShared = profiles.data?.state === "available";
  const shared = useQuery(
    trpc.consumerGuild.list.queryOptions(undefined, {
      enabled: hasShared,
      staleTime: STALE_TIME_SLOW_LIST,
      retry: (count, error) => !isServerGone(error) && count < 2,
    }),
  );
  const manageable = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const halls = useQuery(
    trpc.hall.status.queryOptions(undefined, { retry: 2 }),
  );
  const duels = useQuery(
    trpc.duel.status.queryOptions(undefined, { retry: 2 }),
  );
  const dares = useQuery(
    trpc.dares.status.queryOptions(undefined, { retry: 2 }),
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
    manageable.isError && manageable.data === undefined
      ? manageable
      : undefined,
  ].filter((query) => query !== undefined);

  return {
    servers,
    loading:
      profiles.isPending ||
      manageable.isPending ||
      (hasShared && shared.isPending),
    failed: failures.length > 0,
    retry: () => {
      for (const query of failures) void query.refetch();
    },
  };
}
