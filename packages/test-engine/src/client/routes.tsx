import { useMemo } from "react";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ClockIcon,
  FlaskConicalIcon,
  HouseIcon,
  LayersIcon,
  PieChartIcon,
} from "lucide-react";
import { z } from "zod";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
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
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  CoverageScopeSchema,
  RunStatusSchema,
  RunnerKindSchema,
  TestClassSchema,
  TriggerKindSchema,
  WindowDaysSchema,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { CoveragePage } from "./pages/coverage-page.tsx";
import { EvalsPage } from "./pages/evals-page.tsx";
import { FlakesPage } from "./pages/flakes-page.tsx";
import { OverviewPage } from "./pages/overview-page.tsx";
import { RunDetailPage } from "./pages/run-detail-page.tsx";
import { RunsPage } from "./pages/runs-page.tsx";
import { SlowPage } from "./pages/slow-page.tsx";
import { WorkspacesPage } from "./pages/workspaces-page.tsx";

const windowParam = z
  .union([WindowDaysSchema, z.string()])
  .optional()
  .transform((value) => {
    if (value === 7 || value === "7") return 7 as const;
    if (value === 30 || value === "30") return 30 as const;
    return 14 as const;
  });

const coverageScopeParam = z
  .union([CoverageScopeSchema, z.literal("compare"), z.string()])
  .optional()
  .transform((value) => {
    if (value === "browser" || value === "extended" || value === "compare") {
      return value;
    }
    return "unit" as const;
  });

const windowOnlySearch = z.object({
  window: windowParam,
});

const coverageSearch = z.object({
  window: windowParam,
  scope: coverageScopeParam,
});

const testsFilterSearch = z.object({
  window: windowParam,
  workspace: z.string().min(1).optional(),
  runner: RunnerKindSchema.optional(),
});

const runsFilterSearch = z.object({
  workflow: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  status: RunStatusSchema.optional(),
  testClass: TestClassSchema.optional(),
  trigger: TriggerKindSchema.optional(),
});

const SWITCHER_CURRENT = { label: "Test Engine", mark: "te" } as const;
const PALETTE_LABEL = "Search Test Engine and platform";
const SWITCHER_APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

const themeStore = createThemeStore();
const paletteStore = createCommandPaletteStore();

function TestEngineNav({
  pathname,
  close,
}: {
  readonly pathname: string;
  readonly close?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <>
      <SidebarGroup label="Overview">
        <SidebarItem
          href="/"
          label="Overview"
          icon={HouseIcon}
          current={pathname === "/"}
          renderLink={(link) => (
            <Link
              to="/"
              search={{ window: 14 }}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
        <SidebarItem
          href="/workspaces"
          label="Workspaces"
          icon={LayersIcon}
          current={pathname === "/workspaces"}
          renderLink={(link) => (
            <Link
              to="/workspaces"
              search={{ window: 14 }}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
      </SidebarGroup>
      <SidebarGroup label="Reliability">
        <SidebarItem
          href="/flakes"
          label="Flaky Tests"
          icon={AlertTriangleIcon}
          current={pathname === "/flakes"}
          renderLink={(link) => (
            <Link
              to="/flakes"
              search={{ window: 14 }}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
        <SidebarItem
          href="/slow"
          label="Slowest Tests"
          icon={ClockIcon}
          current={pathname === "/slow"}
          renderLink={(link) => (
            <Link
              to="/slow"
              search={{ window: 14 }}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
      </SidebarGroup>
      <SidebarGroup label="Quality">
        <SidebarItem
          href="/coverage"
          label="Coverage"
          icon={PieChartIcon}
          current={pathname === "/coverage"}
          renderLink={(link) => (
            <Link
              to="/coverage"
              search={{ window: 14, scope: "unit" }}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
        <SidebarItem
          href="/evals"
          label="Evals"
          icon={FlaskConicalIcon}
          current={pathname === "/evals"}
          renderLink={(link) => (
            <Link
              to="/evals"
              search={{ window: 14 }}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
        <SidebarItem
          href="/runs"
          label="Runs"
          icon={ActivityIcon}
          current={pathname === "/runs" || pathname.startsWith("/runs/")}
          renderLink={(link) => (
            <Link
              to="/runs"
              search={{}}
              className={link.className}
              aria-current={link["aria-current"]}
              onClick={close}
            >
              {link.children}
            </Link>
          )}
        />
      </SidebarGroup>
    </>
  );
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
        heading: "Test Engine",
        items: [
          {
            id: "test-engine:overview",
            label: "Overview",
            detail: "/",
            icon: HouseIcon,
            href: "/",
            run: () => {
              onNavigate("/");
            },
          },
          {
            id: "test-engine:workspaces",
            label: "Workspaces",
            detail: "/workspaces",
            icon: LayersIcon,
            href: "/workspaces",
            run: () => {
              onNavigate("/workspaces");
            },
          },
          {
            id: "test-engine:flakes",
            label: "Flaky Tests",
            detail: "/flakes",
            icon: AlertTriangleIcon,
            href: "/flakes",
            run: () => {
              onNavigate("/flakes");
            },
          },
          {
            id: "test-engine:slow",
            label: "Slowest Tests",
            detail: "/slow",
            icon: ClockIcon,
            href: "/slow",
            run: () => {
              onNavigate("/slow");
            },
          },
          {
            id: "test-engine:coverage",
            label: "Coverage",
            detail: "/coverage",
            icon: PieChartIcon,
            href: "/coverage",
            run: () => {
              onNavigate("/coverage");
            },
          },
          {
            id: "test-engine:evals",
            label: "Evals",
            detail: "/evals",
            icon: FlaskConicalIcon,
            href: "/evals",
            run: () => {
              onNavigate("/evals");
            },
          },
          {
            id: "test-engine:runs",
            label: "Runs",
            detail: "/runs",
            icon: ActivityIcon,
            href: "/runs",
            run: () => {
              onNavigate("/runs");
            },
          },
        ],
      },
    ],
    [onNavigate],
  );
  const renderNav = (close?: () => void) => (
    <TestEngineNav pathname={pathname} close={close} />
  );

  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="test-engine"
        surfaces={PLATFORM_SURFACES}
        theme={themeStore}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onNavigate={onNavigate}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={SWITCHER_CURRENT}
        currentAppId="test-engine"
        apps={SWITCHER_APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        navLabel="Test Engine"
        theme={themeStore}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={renderNav}
      >
        <Outlet />
      </ConsoleShell>
    </>
  );
}

const rootRoute = createRootRoute({ component: Shell });

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: windowOnlySearch,
  component: OverviewPage,
});

const workspacesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workspaces",
  validateSearch: windowOnlySearch,
  component: WorkspacesPage,
});

const flakesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/flakes",
  validateSearch: testsFilterSearch,
  component: FlakesPage,
});

const slowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/slow",
  validateSearch: testsFilterSearch,
  component: SlowPage,
});

const coverageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/coverage",
  validateSearch: coverageSearch,
  component: CoveragePage,
});

const evalsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/evals",
  validateSearch: windowOnlySearch,
  component: EvalsPage,
});

const runsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/runs",
  validateSearch: runsFilterSearch,
  component: RunsPage,
});

const runDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/runs/$runId",
  component: RunDetailPage,
});

const routeTree = rootRoute.addChildren([
  overviewRoute,
  workspacesRoute,
  flakesRoute,
  slowRoute,
  coverageRoute,
  evalsRoute,
  runsRoute,
  runDetailRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
}
