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
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  createThemeStore,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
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
const SWITCHER_APPS = CONSOLE_LINKS.filter(
  ({ id }) => id !== "test-engine",
).map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

const themeStore = createThemeStore();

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
  const renderNav = (close?: () => void) => (
    <TestEngineNav pathname={pathname} close={close} />
  );

  return (
    <ConsoleShell
      app={SWITCHER_CURRENT}
      apps={SWITCHER_APPS}
      navLabel="Test Engine"
      theme={themeStore}
      nav={renderNav}
    >
      <Outlet />
    </ConsoleShell>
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
