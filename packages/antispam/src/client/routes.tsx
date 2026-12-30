import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  AtSignIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import {
  ConsoleRouteError,
  focusOnNavigate,
  routerHrefLink,
  useConsolePaletteNavigate,
  useHubHiddenConsoles,
  useRouteSearch,
  zodSearch,
  type ConsoleLinkProps,
} from "@shepherdjerred/console-client";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  createCommandPaletteStore,
  createThemeStore,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import { ActionStatusFilterSchema, VerdictFilterSchema } from "./format.ts";
import "./styles.css";
import { AliasesView } from "./views/aliases-view.tsx";
import { RulesView } from "./views/rules-view.tsx";
import { VerdictsView } from "./views/verdicts-view.tsx";

const theme = createThemeStore();
const paletteStore = createCommandPaletteStore();

const verdictsSearch = zodSearch({
  verdict: VerdictFilterSchema,
  actionStatus: ActionStatusFilterSchema,
});

function makeNavLinkRenderer(
  close?: () => void,
): (props: ConsoleLinkProps) => React.JSX.Element {
  return (props) =>
    routerHrefLink({
      ...props,
      onClick: () => {
        props.onClick?.();
        close?.();
      },
    });
}

function buildPaletteSections(
  navigateTo: (path: "/" | "/rules" | "/aliases") => void,
): PaletteSections<undefined> {
  return [
    {
      heading: "Antispam",
      items: [
        {
          id: "antispam:verdicts",
          label: "Verdicts",
          detail: "/",
          keywords: "overview spam verdicts reconcile undo rescue",
          icon: ShieldAlertIcon,
          href: "/",
          run: () => {
            navigateTo("/");
          },
        },
        {
          id: "antispam:rules",
          label: "Rules & Policies",
          detail: "/rules",
          keywords: "rules policies accounts allowlist blocklist prompt",
          icon: SlidersHorizontalIcon,
          href: "/rules",
          run: () => {
            navigateTo("/rules");
          },
        },
        {
          id: "antispam:aliases",
          label: "Aliases & Health",
          detail: "/aliases",
          keywords: "aliases noisy leaked health flags cursor",
          icon: AtSignIcon,
          href: "/aliases",
          run: () => {
            navigateTo("/aliases");
          },
        },
      ],
    },
  ];
}

function createSidebarNav(
  pathname: string,
): (close?: () => void) => React.JSX.Element {
  return (close) => {
    const renderLink = makeNavLinkRenderer(close);
    return (
      <SidebarGroup label="Antispam">
        <SidebarItem
          href="/"
          label="Verdicts"
          icon={ShieldAlertIcon}
          current={pathname === "/"}
          renderLink={renderLink}
        />
        <SidebarItem
          href="/rules"
          label="Rules & Policies"
          icon={SlidersHorizontalIcon}
          current={pathname === "/rules"}
          renderLink={renderLink}
        />
        <SidebarItem
          href="/aliases"
          label="Aliases & Health"
          icon={AtSignIcon}
          current={pathname === "/aliases"}
          renderLink={renderLink}
        />
      </SidebarGroup>
    );
  };
}

function Shell(): React.JSX.Element {
  const navigate = useNavigate();
  const paletteNavigate = useConsolePaletteNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  useHubHiddenConsoles();
  const apps = CONSOLE_LINKS.map((link) => ({
    ...link,
    current: link.id === "antispam",
  }));

  const localSections = buildPaletteSections((path) => {
    void navigate({ to: path });
  });

  return (
    <ConsoleShell
      app={{ label: "Antispam", mark: "A" }}
      apps={apps}
      theme={theme}
      palette={{ store: paletteStore, label: "Open command palette" }}
      nav={createSidebarNav(pathname)}
    >
      <Outlet />
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="antispam"
        theme={theme}
        localSections={localSections}
        onNavigate={paletteNavigate}
        label="Search Antispam"
        placeholder="Jump to a page or switch console…"
      />
    </ConsoleShell>
  );
}

function VerdictsRouteComponent(): React.JSX.Element {
  const navigate = useNavigate();
  const { verdict = "all", actionStatus = "all" } =
    useRouteSearch(verdictsSearch);
  return (
    <VerdictsView
      verdict={verdict}
      actionStatus={actionStatus}
      onFiltersChange={(next) => {
        void navigate({
          to: "/",
          search: {
            verdict: next.verdict === "all" ? undefined : next.verdict,
            actionStatus:
              next.actionStatus === "all" ? undefined : next.actionStatus,
          },
        });
      }}
    />
  );
}

const rootRoute = createRootRoute({ component: Shell });

const verdictsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: verdictsSearch,
  component: VerdictsRouteComponent,
});

const rulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rules",
  component: RulesView,
});

const aliasesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/aliases",
  component: AliasesView,
});

const routeTree = rootRoute.addChildren([
  verdictsRoute,
  rulesRoute,
  aliasesRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
