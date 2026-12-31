import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { FriendlyPageLoading } from "#src/components/friendly-page.tsx";
import { ServerOverviewView } from "#src/components/manage-server/server-overview-view.tsx";
import { useMyServers } from "#src/hooks/use-my-servers.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { moreLinks } from "#src/lib/server/manage-links.ts";
import { useGuildParams } from "#src/lib/routes/route-params.ts";
import { visibleGuildNavigationItems } from "#src/lib/routes/app-navigation.ts";
import { SESSION_QUERY_OPTIONS } from "#src/lib/query/session-query.ts";

/** `/g/:guildId` and its subscriptions: the server's management page. */
export function GuildOverview() {
  const { guildId } = useGuildParams();
  const trpc = useTRPC();
  const guildsQuery = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const session = useQuery(
    trpc.auth.sessionState.queryOptions(undefined, SESSION_QUERY_OPTIONS),
  );
  const { perms } = usePermissions(guildId);
  const myServers = useMyServers();
  const guilds = Loaded.fromQuery(guildsQuery, ["listManageable"]);
  if (guilds.status === "loading") return <FriendlyPageLoading />;
  const guild = guildsQuery.data?.find((entry) => entry.id === guildId);
  const more = moreLinks({
    guildId,
    sections: visibleGuildNavigationItems(
      (permission) => perms.can(permission.resource, permission.action),
      guild?.customsHistoryAvailable ?? false,
      guild?.hallOfFameEnabled ?? false,
    ),
    serverLinks:
      myServers.servers.find((entry) => entry.id === guildId)?.links ?? [],
  });
  return (
    <ServerOverviewView
      guildId={guildId}
      server={{
        name: guild?.name ?? "Server",
        ownerName:
          guild?.isOwner === true ? session.data?.user?.username : undefined,
        more,
      }}
    />
  );
}
