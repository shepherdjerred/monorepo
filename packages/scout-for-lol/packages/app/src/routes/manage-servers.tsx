import { useQuery } from "@tanstack/react-query";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { Link } from "react-router";
import {
  FriendlyPage,
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { ServerCard } from "#src/components/manage-server/server-card.tsx";
import { trackOutboundClick } from "#src/lib/analytics.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { plural } from "#src/lib/server/manage.ts";

const INSTALL_URL = "/api/discord/install?surface=manage_servers";

/** Servers with a community page this viewer can open. */
function useLadderServers(): ReadonlySet<string> {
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

function AddScout() {
  return (
    <a
      href={INSTALL_URL}
      className={chipVariants({ variant: "go" })}
      onClick={(clickEvent) => {
        trackOutboundClick(clickEvent, "bot_install_click", INSTALL_URL, {
          surface: "manage_servers",
        });
      }}
    >
      Add Scout to a server
    </a>
  );
}

export function ManageServers() {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const ladders = useLadderServers();
  // `guild.listManageable` is the set of guilds this viewer may administer, so
  // a stale copy lists servers they may no longer manage. Access-bearing, and
  // therefore strict.
  if (query.isError) {
    return (
      <FriendlyPageUnavailable
        id="servers-unavailable"
        title="Your servers didn’t load"
        lead="Scout could not read your server list."
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.data === undefined) return <FriendlyPageLoading rows={3} />;
  const guilds = query.data;
  const setupGuide = (
    <Link to="/welcome" className={chipVariants({ variant: "ghost" })}>
      Setup guide
    </Link>
  );
  return (
    <FriendlyPage>
      <PageTitle
        title="Your servers"
        {...(guilds.length === 0
          ? {}
          : {
              facts: `Scout is in ${plural(guilds.length, "server")} you manage.`,
            })}
        actions={
          guilds.length === 0 ? undefined : (
            <>
              {setupGuide}
              <AddScout />
            </>
          )
        }
      />
      {guilds.length === 0 ? (
        <PageState
          kind="empty"
          id="no-servers"
          title="No servers to manage"
          actions={
            <>
              <AddScout />
              {setupGuide}
            </>
          }
        />
      ) : (
        <ul className="m-0 grid list-none gap-7 p-0 min-[900px]:grid-cols-2">
          {guilds.map((guild) => (
            <li key={guild.id} className="grid min-w-0">
              <ServerCard guild={guild} hasLadder={ladders.has(guild.id)} />
            </li>
          ))}
        </ul>
      )}
    </FriendlyPage>
  );
}
