import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  useParams,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  ButtonLink,
  HeaderBar,
  State,
  createThemeStore,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import {
  ConsoleRouteError,
  RouterLink,
  focusOnNavigate,
  searchText as SearchTextSchema,
  useRouteSearch,
  zodSearch,
} from "@shepherdjerred/console-client";
import { z } from "zod";
import { StageFilterSchema } from "#shared/contract.ts";
import { DashboardPage } from "#client/pages/dashboard-page.tsx";
import { EventsPage } from "#client/pages/events-page.tsx";
import { ExplorePage } from "#client/pages/explore-page.tsx";
import { FrictionPage } from "#client/pages/friction-page.tsx";
import { OverviewPage } from "#client/pages/overview-page.tsx";
import { SessionPage } from "#client/pages/session-page.tsx";
import { SqlPage } from "#client/pages/sql-page.tsx";
import { AnalyticsShell } from "#client/shell.tsx";
import { AnalyticsThemeProvider } from "#client/theme-context.tsx";
import {
  BUILTIN_DASHBOARD_MAP,
  DashboardIdSchema,
} from "#shared/dashboards.ts";

const ShortWindowSchema = z
  .union([z.literal(7), z.literal(30), z.literal("7"), z.literal("30")])
  .transform((value): 7 | 30 => (Number(value) === 30 ? 30 : 7));

const LongWindowSchema = z
  .union([
    z.literal(7),
    z.literal(30),
    z.literal(90),
    z.literal("7"),
    z.literal("30"),
    z.literal("90"),
  ])
  .transform((value): 7 | 30 | 90 => {
    const num = Number(value);
    if (num === 7) return 7;
    if (num === 90) return 90;
    return 30;
  });

const ExploreTabSchema = z.enum(["trends", "funnel", "retention"]);

const NonEmptyTextSchema = SearchTextSchema.transform((value) =>
  value.trim(),
).refine((value) => value.length > 0 && value.length <= 256);

const DashboardParamsSchema = z.object({ dashboardId: z.string() });
const SessionParamsSchema = z.object({ sessionId: z.string() });

export const overviewSearch = zodSearch({
  days: ShortWindowSchema,
});

export const dashboardSearch = zodSearch({
  days: LongWindowSchema,
  siteKey: NonEmptyTextSchema,
});

export const exploreSearch = zodSearch({
  tab: ExploreTabSchema,
  days: LongWindowSchema,
  siteKey: NonEmptyTextSchema,
});

export const frictionSearch = zodSearch({
  days: ShortWindowSchema,
  siteKey: NonEmptyTextSchema,
  stage: StageFilterSchema,
});

export const eventsSearch = zodSearch({
  siteKey: NonEmptyTextSchema,
  event: NonEmptyTextSchema,
  guildId: NonEmptyTextSchema,
  distinctId: NonEmptyTextSchema,
  stage: StageFilterSchema,
});

export const sqlSearch = zodSearch({
  preset: NonEmptyTextSchema,
});

function OverviewRouteComponent(): React.JSX.Element {
  const { days = 7 } = useRouteSearch(overviewSearch);
  return <OverviewPage days={days} />;
}

function DashboardRouteComponent(): React.JSX.Element {
  const rawParams: unknown = useParams({ strict: false });
  const parsedParams = DashboardParamsSchema.safeParse(rawParams);
  const rawId = parsedParams.success ? parsedParams.data.dashboardId : "";
  const parsed = DashboardIdSchema.safeParse(rawId);
  const { days, siteKey } = useRouteSearch(dashboardSearch);

  if (!parsed.success) {
    return (
      <main id="main" className="an-main">
        <title>Dashboard Not Found · Analytics</title>
        <HeaderBar title="Dashboard Not Found" titleId="main-heading" />
        <State
          kind="error"
          action={
            <ButtonLink render={<RouterLink href="/" />}>
              Back to Overview
            </ButtonLink>
          }
        >
          Unknown dashboard &ldquo;{rawId}&rdquo;.
        </State>
      </main>
    );
  }

  const defaultDays = BUILTIN_DASHBOARD_MAP[parsed.data].defaultDays;
  const fallbackDays: 7 | 30 | 90 =
    defaultDays === 7 ? 7 : defaultDays === 90 ? 90 : 30;

  return (
    <DashboardPage
      dashboardId={parsed.data}
      days={days ?? fallbackDays}
      siteKey={siteKey}
    />
  );
}

function ExploreRouteComponent(): React.JSX.Element {
  const { tab = "trends", days = 30, siteKey } = useRouteSearch(exploreSearch);
  return <ExplorePage tab={tab} days={days} siteKey={siteKey} />;
}

function FrictionRouteComponent(): React.JSX.Element {
  const {
    days = 7,
    siteKey,
    // A beta site has no prod events, so one site covers every stage until the
    // reader picks one.
    stage = siteKey === undefined ? "prod" : "all",
  } = useRouteSearch(frictionSearch);
  return <FrictionPage days={days} siteKey={siteKey} stage={stage} />;
}

function SessionRouteComponent(): React.JSX.Element {
  const rawParams: unknown = useParams({ strict: false });
  const parsedParams = SessionParamsSchema.safeParse(rawParams);
  const sessionId = parsedParams.success ? parsedParams.data.sessionId : "";
  return <SessionPage sessionId={sessionId} />;
}

function EventsRouteComponent(): React.JSX.Element {
  const {
    siteKey,
    event,
    guildId,
    distinctId,
    stage = "prod",
  } = useRouteSearch(eventsSearch);
  return (
    <EventsPage
      siteKey={siteKey}
      event={event}
      guildId={guildId}
      distinctId={distinctId}
      stage={stage}
    />
  );
}

function SqlRouteComponent(): React.JSX.Element {
  const { preset } = useRouteSearch(sqlSearch);
  return <SqlPage initialPreset={preset} />;
}

function NotFoundComponent(): React.JSX.Element {
  return (
    <main id="main" className="an-main">
      <title>Page Not Found · Analytics</title>
      <HeaderBar title="Page Not Found" titleId="main-heading" />
      <State
        kind="empty"
        action={
          <ButtonLink render={<RouterLink href="/" />}>
            Go to Overview
          </ButtonLink>
        }
      >
        No analytics view matches this URL.
      </State>
    </main>
  );
}

/**
 * Creates the Analytics TanStack Router instance.
 * Browser callers pass a shared `ThemeStore`; tests may pass a memory `RouterHistory`.
 */
export function createAppRouter(
  history?: RouterHistory,
  theme: ThemeStore = createThemeStore(),
) {
  const rootRoute = createRootRoute({
    component: () => (
      <AnalyticsThemeProvider store={theme}>
        <AnalyticsShell>
          <Outlet />
        </AnalyticsShell>
      </AnalyticsThemeProvider>
    ),
    notFoundComponent: NotFoundComponent,
  });

  const overviewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    validateSearch: overviewSearch,
    component: OverviewRouteComponent,
  });

  const dashboardRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/dashboards/$dashboardId",
    validateSearch: dashboardSearch,
    component: DashboardRouteComponent,
  });

  const exploreRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/explore",
    validateSearch: exploreSearch,
    component: ExploreRouteComponent,
  });

  const frictionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/friction",
    validateSearch: frictionSearch,
    component: FrictionRouteComponent,
  });

  const sessionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/sessions/$sessionId",
    component: SessionRouteComponent,
  });

  const eventsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/events",
    validateSearch: eventsSearch,
    component: EventsRouteComponent,
  });

  const sqlRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/sql",
    validateSearch: sqlSearch,
    component: SqlRouteComponent,
  });

  const routeTree = rootRoute.addChildren([
    overviewRoute,
    dashboardRoute,
    exploreRoute,
    frictionRoute,
    sessionRoute,
    eventsRoute,
    sqlRoute,
  ]);

  const router = createRouter({
    routeTree,
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });

  if ("document" in globalThis) {
    focusOnNavigate(router);
  }

  return router;
}
