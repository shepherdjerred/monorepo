import {
  ShellFrame,
  Sidebar,
  SidebarGroup,
  SidebarItem,
  State,
} from "@shepherdjerred/console-ui";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import { ArchiveIcon, BotIcon, GaugeIcon } from "lucide-react";
import {
  AgentDetailPage,
  agentDetailSearch,
} from "./pages/agent-detail-page.tsx";
import { ArchivePage, archiveSearch } from "./pages/archive-page.tsx";
import { FleetPage, fleetSearch } from "./pages/fleet-page.tsx";
import { QuotasPage } from "./pages/quotas-page.tsx";

function Shell(): React.JSX.Element {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });

  return (
    <ShellFrame
      sidebar={
        <Sidebar label="Agents">
          <SidebarGroup label="Registry">
            <SidebarItem
              href="/"
              label="Fleet (Now)"
              icon={BotIcon}
              current={pathname === "/" || pathname.startsWith("/a/")}
              renderLink={(link) => (
                <Link to="/" className={link.className}>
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
                <Link to="/archive" className={link.className}>
                  {link.children}
                </Link>
              )}
            />
            <SidebarItem
              href="/quotas"
              label="Quotas & Priorities"
              icon={GaugeIcon}
              current={pathname === "/quotas"}
              renderLink={(link) => (
                <Link to="/quotas" className={link.className}>
                  {link.children}
                </Link>
              )}
            />
          </SidebarGroup>
        </Sidebar>
      }
    >
      <Outlet />
    </ShellFrame>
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

const quotasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/quotas",
  component: QuotasPage,
});

const routeTree = rootRoute.addChildren([
  fleetRoute,
  archiveRoute,
  agentDetailRoute,
  quotasRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
}
