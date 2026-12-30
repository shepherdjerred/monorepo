import {
  ButtonLink,
  ConsoleCommandPalette,
  ConsoleShell,
  HeaderBar,
  IconButton,
  ShortcutSheet,
  SidebarGroup,
  SidebarItem,
  State,
  createCommandPaletteStore,
  type PaletteSections,
  type SidebarLinkProps,
} from "@shepherdjerred/console-ui";
import {
  ConsoleRouteError,
  focusOnNavigate,
  hubFederatedSearch,
  useConsolePaletteNavigate,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  useRouterState,
  type AnyRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  ArchiveIcon,
  InboxIcon,
  KeyboardIcon,
  LayersIcon,
  PinIcon,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { BoardPage } from "./pages/board.tsx";
import { FocusedPage } from "./pages/focused.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { OutlinePage } from "./pages/outline.tsx";
import { boardSearch, focusedSearch, inboxSearch } from "./search.ts";
import { CURRENT_APP, SWITCHER_APPS } from "./shell/app-nav.ts";
import { ShellContext } from "./shell/shell-context.tsx";
import { artifactsShortcutRegistry, useShortcuts } from "./shell/shortcuts.ts";
import { themeStore } from "./shell/theme.ts";

const PALETTE_LABEL = "Search Artifacts and platform";
const paletteStore = createCommandPaletteStore();

function NotFound(): React.JSX.Element {
  return (
    <main id="content" tabIndex={-1}>
      <title>Not found · Artifacts</title>
      <HeaderBar title="Page not found" />
      <State
        kind="empty"
        action={
          <ButtonLink render={<Link to="/" />}>Back to the inbox</ButtonLink>
        }
      >
        There is nothing at this address.
      </State>
    </main>
  );
}

function routerLink(close: (() => void) | undefined) {
  return function renderLink({
    href,
    className,
    "aria-current": ariaCurrent,
    children,
  }: SidebarLinkProps) {
    return (
      <Link<AnyRouter, string, string>
        to={href}
        activeOptions={{ exact: true, includeSearch: true }}
        className={className}
        aria-current={ariaCurrent}
        onClick={close}
      >
        {children}
      </Link>
    );
  };
}

function makeArtifactsNav(inboxActive: boolean, activeTab: string) {
  return (close: (() => void) | undefined): React.JSX.Element => (
    <SidebarGroup label="Review">
      <SidebarItem
        href="/"
        label="Inbox"
        icon={InboxIcon}
        current={inboxActive && activeTab === "review"}
        renderLink={routerLink(close)}
      />
      <SidebarItem
        href="/?tab=active"
        label="Active"
        icon={LayersIcon}
        current={inboxActive && activeTab === "active"}
        renderLink={routerLink(close)}
      />
      <SidebarItem
        href="/?tab=kept"
        label="Kept"
        icon={PinIcon}
        current={inboxActive && activeTab === "kept"}
        renderLink={routerLink(close)}
      />
      <SidebarItem
        href="/?tab=archived"
        label="Archived"
        icon={ArchiveIcon}
        current={inboxActive && activeTab === "archived"}
        renderLink={routerLink(close)}
      />
    </SidebarGroup>
  );
}

function ArtifactsShell(): React.JSX.Element {
  const location = useRouterState({
    select: (state) => state.location,
  });
  const { pathname, searchStr } = location;
  const searchTab = new URLSearchParams(searchStr).get("tab") ?? "review";
  const railStatus = useHubRailStatus();
  const [sheet, setSheet] = useState(false);

  const boardMatch = /^\/b\/([^/]+)$/.exec(pathname);
  const focusedMatch = /^\/a\/([^/]+)$/.exec(pathname);
  const inboxActive = pathname === "/";
  const isWorkspace = boardMatch !== null || focusedMatch !== null;
  const boardSlug = boardMatch?.[1];

  const shell = useMemo(
    () => ({
      openShortcuts: () => {
        setSheet(true);
      },
    }),
    [],
  );

  useShortcuts([
    {
      key: "?",
      run: () => {
        setSheet((value) => !value);
      },
    },
  ]);

  const openSheet = useCallback((): void => {
    setSheet(true);
  }, []);

  const onNavigate = useConsolePaletteNavigate();

  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Artifacts",
        items: [
          {
            id: "artifacts:inbox",
            label: "Review inbox",
            detail: "/",
            icon: InboxIcon,
            href: "/",
            run: () => {
              onNavigate("/");
            },
          },
          {
            id: "artifacts:inbox:active",
            label: "Active boards",
            detail: "/?tab=active",
            icon: InboxIcon,
            href: "/?tab=active",
            run: () => {
              onNavigate("/?tab=active");
            },
          },
          {
            id: "artifacts:inbox:kept",
            label: "Kept boards",
            detail: "/?tab=kept",
            icon: InboxIcon,
            href: "/?tab=kept",
            run: () => {
              onNavigate("/?tab=kept");
            },
          },
          {
            id: "artifacts:inbox:archived",
            label: "Archived boards",
            detail: "/?tab=archived",
            icon: InboxIcon,
            href: "/?tab=archived",
            run: () => {
              onNavigate("/?tab=archived");
            },
          },
        ],
      },
    ],
    [onNavigate],
  );

  return (
    <ShellContext value={shell}>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="artifacts"
        surfaces={PLATFORM_SURFACES}
        theme={themeStore}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onOpenShortcuts={openSheet}
        onNavigate={onNavigate}
        label={PALETTE_LABEL}
      />
      {boardSlug === undefined ? null : (
        <Link
          className="ui-skip-link"
          to="/b/$slug/outline"
          params={{ slug: boardSlug }}
        >
          Review this board as a list
        </Link>
      )}
      <ConsoleShell
        key={isWorkspace ? "workspace" : "standard"}
        app={CURRENT_APP}
        currentAppId="artifacts"
        apps={SWITCHER_APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        {...(isWorkspace
          ? { pageType: "workspace" as const, defaultSidebarCollapsed: true }
          : {})}
        navLabel="Artifacts"
        theme={themeStore}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        skipLinkTarget="#content"
        nav={makeArtifactsNav(inboxActive, searchTab)}
        sidebarActions={
          <IconButton
            icon={KeyboardIcon}
            label="Keyboard shortcuts"
            aria-keyshortcuts="?"
            title="Keyboard shortcuts (?)"
            onClick={openSheet}
          />
        }
        topBarActions={
          <button
            type="button"
            className="ui-topbar-btn"
            aria-label="Keyboard shortcuts"
            aria-keyshortcuts="?"
            onClick={openSheet}
          >
            <KeyboardIcon aria-hidden="true" />
          </button>
        }
      >
        <Outlet />
      </ConsoleShell>
      <ShortcutSheet
        registry={artifactsShortcutRegistry}
        open={sheet}
        onOpenChange={setSheet}
      />
    </ShellContext>
  );
}

const rootRoute = createRootRoute({
  component: ArtifactsShell,
  notFoundComponent: NotFound,
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: inboxSearch,
  component: InboxPage,
});

const focusedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/a/$artifactId",
  validateSearch: focusedSearch,
  component: FocusedPage,
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/b/$slug",
  validateSearch: boardSearch,
  component: BoardPage,
});

const outlineRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/b/$slug/outline",
  component: OutlinePage,
});

const routeTree = rootRoute.addChildren([
  inboxRoute,
  focusedRoute,
  boardRoute,
  outlineRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    // No JSON on top of the query-string decoder, so a value reaches its
    // schema as typed and a string is written back unquoted (`?v=2`).
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router, ["#main-heading", "#content"]);
  return router;
}
