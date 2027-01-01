import { Skeleton } from "@scout-for-lol/design-system/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { SquarePen } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ExploreNavigationSection } from "#src/components/explore/explore-navigation-section.tsx";
import { type MyServers, useMyServers } from "#src/hooks/use-my-servers.ts";
import { STATUS_READ } from "#src/lib/query/retry-read.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  currentNavigationTarget,
  isExplorePath,
  type NavigationGroup,
  type NavigationItem,
  navigationGroups,
} from "#src/lib/routes/app-navigation.ts";
import {
  collapsedServers,
  EXPLORE_MENU_SERVERS,
  MENU_SERVERS,
} from "#src/lib/server/my-servers.ts";
import { serverPath } from "#src/lib/server/server-path.ts";

function getActiveConversationId(pathname: string): string | null {
  const match = /^\/(?:app\/)?explore\/([^/]+)/.exec(pathname);
  if (!match) return null;
  return match[1] === "s" ? null : (match[1] ?? null);
}

function NavigationLink(props: { item: NavigationItem; current: boolean }) {
  return (
    <li>
      <Link
        to={props.item.to}
        aria-current={props.current ? "page" : undefined}
        className="scout-app-sidebar-link"
      >
        <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">
          {props.item.label}
        </span>
      </Link>
    </li>
  );
}

/** One heading and its links. `beforeLast` goes in ahead of the final link. */
function NavigationSection(props: {
  group: NavigationGroup;
  current: string | undefined;
  beforeLast?: ReactNode;
}) {
  // The menu can be on the page twice, in the sidebar and in the phone sheet.
  const headingId = useId();
  const { items, label } = props.group;
  const link = (item: NavigationItem) => (
    <NavigationLink
      key={item.to}
      item={item}
      current={item.to === props.current}
    />
  );
  // The list carries the name, not a landmark: pages have regions called "You".
  return (
    <div className="shrink-0">
      <h2 id={headingId} className="scout-app-sidebar-heading">
        {label}
      </h2>
      <ul className="scout-app-sidebar-list" aria-labelledby={headingId}>
        {items.slice(0, -1).map((item) => link(item))}
        {props.beforeLast}
        {items.slice(-1).map((item) => link(item))}
      </ul>
    </div>
  );
}

/** What stands in the server list while it is not, or not fully, there. */
function ServersStatus(props: { servers: MyServers }) {
  if (props.servers.failed) {
    return (
      <li className="scout-app-sidebar-note">
        <span role="status">Servers didn&apos;t load</span>
        <button
          type="button"
          className="scout-app-sidebar-action"
          onClick={props.servers.retry}
        >
          Retry
        </button>
      </li>
    );
  }
  return props.servers.loading ? (
    <li className="px-3 py-2.5">
      <span className="sr-only">Loading servers</span>
      <Skeleton className="h-4 w-32" />
    </li>
  ) : null;
}

function ChatsSection(props: { activeConversationId: string | null }) {
  const navigate = useNavigate();
  return (
    <section
      className="flex min-h-64 flex-1 flex-col overflow-hidden border-t border-scout-border/60 pt-2.5"
      aria-label="Recent chats"
    >
      <div className="flex shrink-0 items-center justify-between px-2.5 pb-1">
        <p className="scout-app-sidebar-heading !m-0 !p-0">Chats</p>
        <button
          type="button"
          title="New chat"
          aria-label="New chat"
          className="flex size-6 items-center justify-center rounded text-scout-subtle transition-colors hover:bg-scout-hover hover:text-scout-ink"
          onClick={() => {
            void navigate("/explore");
          }}
        >
          <SquarePen className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <ExploreNavigationSection activeId={props.activeConversationId} />
      </div>
    </section>
  );
}

function useNavigationAvailability() {
  const trpc = useTRPC();
  const explore = useQuery(trpc.explore.status.queryOptions());
  const profiles = useQuery(
    trpc.consumerPlayer.status.queryOptions(undefined, STATUS_READ),
  );
  const challenges = useQuery(
    trpc.challenge.status.queryOptions(undefined, STATUS_READ),
  );
  const clash = useQuery(
    trpc.clash.status.queryOptions(undefined, STATUS_READ),
  );
  return {
    exploreAvailable: explore.data?.enabled === true,
    profilesAvailable: profiles.data?.state === "available",
    challengesAvailable: challenges.data?.enabled === true,
    clashAvailable: clash.data?.state === "available",
  };
}

export function AppNavigation() {
  const location = useLocation();
  const availability = useNavigationAvailability();
  const servers = useMyServers();
  const [showAll, setShowAll] = useState(false);

  const current = currentNavigationTarget(location);
  const currentServer = servers.servers.find(
    (server) => serverPath(server.id) === current,
  );
  const showChats =
    isExplorePath(location.pathname) && availability.exploreAvailable;
  const collapsed = collapsedServers(servers.servers, {
    limit: showChats ? EXPLORE_MENU_SERVERS : MENU_SERVERS,
    currentId: currentServer?.id,
  });
  const collapsible = collapsed.length < servers.servers.length;

  const groups = navigationGroups({
    ...availability,
    sharesNoServer: servers.none,
    servers: showAll ? servers.servers : collapsed,
  });

  return (
    <nav className="scout-app-sidebar-nav" aria-label="App navigation">
      {groups.map((group) => (
        <NavigationSection
          key={group.label}
          group={group}
          current={current}
          beforeLast={
            group.label === "Servers" ? (
              <>
                {collapsible ? (
                  <li>
                    <button
                      type="button"
                      aria-expanded={showAll}
                      className="scout-app-sidebar-action"
                      onClick={() => {
                        setShowAll(!showAll);
                      }}
                    >
                      {showAll
                        ? "Show fewer"
                        : `Show all ${servers.servers.length.toString()}`}
                    </button>
                  </li>
                ) : null}
                <ServersStatus servers={servers} />
              </>
            ) : undefined
          }
        />
      ))}
      {showChats ? (
        <ChatsSection
          activeConversationId={getActiveConversationId(location.pathname)}
        />
      ) : null}
    </nav>
  );
}
