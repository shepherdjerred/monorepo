import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { FriendlyPageLoading } from "#src/components/friendly-page.tsx";
import { ServerOverviewView } from "#src/components/manage-server/server-overview-view.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useGuildParams } from "#src/lib/routes/route-params.ts";
import { visibleGuildNavigationItems } from "#src/lib/routes/app-navigation.ts";
import { SESSION_QUERY_OPTIONS } from "#src/lib/query/session-query.ts";

/** Sections the page has no panel for, when the server has them. */
const UNPANELLED: ReadonlySet<string> = new Set(["customs", "hall-of-fame"]);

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
  const guilds = Loaded.fromQuery(guildsQuery, ["listManageable"]);
  if (guilds.status === "loading") return <FriendlyPageLoading />;
  const guild = guildsQuery.data?.find((entry) => entry.id === guildId);
  const more = visibleGuildNavigationItems(
    (permission) => perms.can(permission.resource, permission.action),
    guild?.customsHistoryAvailable ?? false,
    guild?.hallOfFameEnabled ?? false,
  )
    .filter((item) => UNPANELLED.has(item.to))
    .map((item) => ({ to: `/g/${guildId}/${item.to}`, label: item.label }));
  return (
    <ServerOverviewView
      guildId={guildId}
      server={{
        name: guild?.name ?? "Server",
        ownerName:
          guild?.isOwner === true ? session.data?.user?.username : undefined,
        more: [...more, { to: "/welcome", label: "Setup guide" }],
      }}
    />
  );
}
