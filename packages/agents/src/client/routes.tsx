import { useMemo } from "react";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  DEFAULT_PLATFORM_SURFACES,
  SidebarGroup,
  SidebarItem,
  State,
  createCommandPaletteStore,
  createThemeStore,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import {
  hubFederatedSearch,
  useConsolePaletteNavigate,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import { ArchiveIcon, BotIcon } from "lucide-react";
import {
  AgentDetailPage,
  agentDetailSearch,
} from "./pages/agent-detail-page.tsx";
import { ArchivePage, archiveSearch } from "./pages/archive-page.tsx";
import { FleetPage, fleetSearch } from "./pages/fleet-page.tsx";

const CURRENT_APP = { label: "Agents", mark: "Ag" } as const;
const PALETTE_LABEL = "Search Agents and platform";
const themeStore = createThemeStore();
const paletteStore = createCommandPaletteStore();

function AgentsNav({
  pathname,
  close,
}: {
  readonly pathname: string;
  readonly close?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <SidebarGroup label="Registry">
      <SidebarItem
        href="/"
        label="Fleet (Now)"
        icon={BotIcon}
        current={pathname === "/" || pathname.startsWith("/a/")}
        renderLink={(link) => (
          <Link
            to="/"
            className={link.className}
            aria-current={link["aria-current"]}
            onClick={close}
          >
            {link.children}
          </Link>
        )}
      />
      <SidebarItem
        href="/archive"
        label="Discover & Archive"
        icon={ArchiveIcon}
        current={pathname === "/archive"}
        renderLink={(link) => (
          <Link
            to="/archive"
            className={link.className}
            aria-current={link["aria-current"]}
            onClick={close}
          >
            {link.children}
          </Link>
        )}
      />
    </SidebarGroup>
  );
}

function makeAgentsNav(
  pathname: string,
): (close?: () => void) => React.JSX.Element {
  return (close) => <AgentsNav pathname={pathname} close={close} />;
}

function Shell(): React.JSX.Element {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const railStatus = useHubRailStatus();
  const onNavigate = useConsolePaletteNavigate();

  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Registry",
        items: [
          {
            id: "agents:fleet",
            label: "Fleet (Now)",
            detail: "/",
            icon: BotIcon,
            href: "/",
            run: () => {
              onNavigate("/");
            },
          },
          {
            id: "agents:archive",
            label: "Discover & Archive",
            detail: "/archive",
            icon: ArchiveIcon,
            href: "/archive",
            run: () => {
              onNavigate("/archive");
            },
          },
        ],
      },
    ],
    [onNavigate],
  );

  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="agents"
        surfaces={DEFAULT_PLATFORM_SURFACES}
        theme={themeStore}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onNavigate={onNavigate}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={CURRENT_APP}
        currentAppId="agents"
        surfaces={DEFAULT_PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        navLabel="Agents"
        theme={themeStore}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={makeAgentsNav(pathname)}
      >
        <Outlet />
      </ConsoleShell>
    </>
  );
}

function NotFound(): React.JSX.Element {
  return (
    <main id="main" className="agents-main">
      <State kind="empty">Page not found.</State>
    </main>
  );
}

const rootRoute = createRootRoute({
  component: Shell,
  notFoundComponent: NotFound,
});

const fleetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: fleetSearch,
  component: FleetPage,
});

const archiveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/archive",
  validateSearch: archiveSearch,
  component: ArchivePage,
});

const agentDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/a/$key",
  validateSearch: agentDetailSearch,
  component: AgentDetailPage,
});

const routeTree = rootRoute.addChildren([
  fleetRoute,
  archiveRoute,
  agentDetailRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
}
