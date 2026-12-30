import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  ShortcutSheet,
  SidebarGroup,
  SidebarItem,
  ToastProvider,
  createCommandPaletteStore,
  createThemeStore,
  type PaletteSections,
} from "@shepherdjerred/console-ui";
import {
  ConsoleRouteError,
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
import { runDetailHelpers } from "./repro-command.ts";
import { testEngineShell } from "./shortcuts.ts";
import { useTRPC } from "./trpc.ts";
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

const runDetailStatusParam = z
  .string()
  .optional()
  .transform((value) => {
    const parsed = runDetailHelpers.statusParamSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  });

const runDetailSearch = z.object({
  status: runDetailStatusParam,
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

function isNavItemCurrent(to: string, pathname: string): boolean {
  return to === "/runs"
    ? pathname === "/runs" || pathname.startsWith("/runs/")
    : pathname === to;
}

function TestEngineNav({
  pathname,
  close,
}: {
  readonly pathname: string;
  readonly close?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <>
      {testEngineShell.navGroups.map((group) => (
        <SidebarGroup key={group.label} label={group.label}>
          {group.items.map(({ to, label, icon, search }) => (
            <SidebarItem
              key={to}
              href={to}
              label={label}
              icon={icon}
              current={isNavItemCurrent(to, pathname)}
              renderLink={({ className, children, ...rest }) => (
                <Link
                  to={to}
                  search={search}
                  className={className}
                  aria-current={rest["aria-current"]}
                  onClick={close}
                >
                  {children}
                </Link>
              )}
            />
          ))}
        </SidebarGroup>
      ))}
    </>
  );
}

function Shell(): React.JSX.Element {
  const trpc = useTRPC();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const railStatus = useHubRailStatus();
  const onNavigate = useConsolePaletteNavigate();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const openShortcuts = useCallback((): void => {
    setShortcutsOpen(true);
  }, []);

  const shortcutsRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) return;
      return testEngineShell.registerShortcuts(testEngineShell.shortcuts, {
        navigate: onNavigate,
        openShortcuts,
      });
    },
    [onNavigate, openShortcuts],
  );

  // Read already-loaded entities from the query cache for local ⌘K search.
  const cachedSummary = useQuery({
    ...trpc.overview.summary.queryOptions({ windowDays: 14 }),
    enabled: false,
  });
  const cachedRuns = useQuery({
    ...trpc.runs.list.queryOptions({ limit: 100 }),
    enabled: false,
  });
  const cachedRecentRuns = useQuery({
    ...trpc.runs.list.queryOptions({ limit: 8 }),
    enabled: false,
  });
  const cachedFlakes = useQuery({
    ...trpc.flakes.list.queryOptions({ windowDays: 14, limit: 100 }),
    enabled: false,
  });
  const cachedEvals = useQuery({
    ...trpc.evals.suites.queryOptions({ windowDays: 14 }),
    enabled: false,
  });

  const localSections = useMemo<PaletteSections<undefined>>(
    () =>
      testEngineShell.buildPaletteSections({
        workspaces: cachedSummary.data?.workspaces ?? [],
        runs: cachedRuns.data ?? cachedRecentRuns.data ?? [],
        flakes: cachedFlakes.data ?? [],
        evals: cachedEvals.data ?? [],
        onNavigate,
      }),
    [
      cachedSummary.data?.workspaces,
      cachedRuns.data,
      cachedRecentRuns.data,
      cachedFlakes.data,
      cachedEvals.data,
      onNavigate,
    ],
  );
  const renderNav = (close?: () => void) => (
    <TestEngineNav pathname={pathname} close={close} />
  );

  return (
    <ToastProvider>
      <span ref={shortcutsRef} hidden />
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="test-engine"
        surfaces={PLATFORM_SURFACES}
        theme={themeStore}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onOpenShortcuts={openShortcuts}
        onNavigate={onNavigate}
        label={PALETTE_LABEL}
      />
      <ShortcutSheet
        registry={testEngineShell.shortcuts}
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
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
    </ToastProvider>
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
  validateSearch: runDetailSearch,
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
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
}
