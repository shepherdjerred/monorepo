import { focusOnNavigate } from "@shepherdjerred/console-client";
import { Button, State } from "@shepherdjerred/console-ui";
import { IncidentsPages } from "@shepherdjerred/incidents/hub-client";
import { incidentListSearch } from "@shepherdjerred/incidents/hub-search";
import { experimentsListSearch } from "@shepherdjerred/experiments/browser/search";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { PlusIcon } from "lucide-react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  Navigate,
  useParams,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ComponentType } from "react";
import { z } from "zod";

import { experimentsEnabled, registry } from "./modules.ts";
import { SERVICE_ALIASES } from "./ops/service-aliases.ts";
import { checkNavTargets } from "./platform/module.ts";
import * as Page from "./routes/pages.ts";
import {
  alertsSearch,
  clusterSearch,
  historySearch,
  homeSearch,
  promotionSearch,
  rangeSearch,
  renovateSearch,
  reportDetailSearch,
  reportsSearch,
  reviewSearch,
  serviceSearch,
  traceDetailSearch,
  tracesSearch,
} from "./routes/search.ts";
import { Shell } from "./shell.tsx";
import { createSecurityRoutes } from "./security-routes.tsx";
import {
  AgentDetailPage,
  AgentsArchivePage,
  AgentsFleetPage,
} from "#modules/agents/client.tsx";
import {
  agentDetailSearch,
  agentsArchiveSearch,
  agentsFleetSearch,
} from "#modules/agents/api.ts";
import {
  DetailPage as ExperimentDetailPage,
  ListPage as ExperimentsListPage,
  NewPage as NewExperimentPage,
} from "#modules/experiments/client.tsx";
import { BrimOverviewPage } from "#modules/brim/overview.tsx";
import { BrimPrioritiesPage } from "#modules/brim/priorities.tsx";
import { BrimRequestPage } from "#modules/brim/request.tsx";
import { BrimSessionPage, BrimSessionsPage } from "#modules/brim/sessions.tsx";
import { BrimUsagePage } from "#modules/brim/usage.tsx";
import { llmTracesSearch } from "#modules/llm/api.ts";
import {
  LlmOverviewPage,
  LlmPoliciesPage,
  LlmSpendPage,
  LlmTracesPage,
} from "#modules/llm/client.tsx";
import { TraceDetailPage, TracesListPage } from "#modules/traces/client.tsx";
import { openQuickCreateIssue } from "#modules/tracker/store.ts";

function NotFoundPage(): React.JSX.Element {
  return (
    <main>
      <State kind="empty">Page not found.</State>
    </main>
  );
}

/** A page that failed to render: the shell and its navigation stay. */
function RouteError(): React.JSX.Element {
  return (
    <main>
      <State kind="error">Something went wrong.</State>
    </main>
  );
}

// Path parameters, validated: the route tree is not registered globally
// (declaration merging needs an `interface`, which the lint forbids), so a
// route reads its params loosely and parses them here, typed.
const IdParams = z.object({ id: z.string() });
const DigestParams = z.object({ kind: z.string(), periodKey: z.string() });
const IncidentParams = z.object({ ref: z.string() });
const TraceParams = z.object({ traceId: z.string() });
const AgentParams = z.object({ key: z.string() });
const SessionParams = z.object({ sessionId: z.string() });
const CaptureParams = SessionParams.extend({ captureId: z.string() });

function useRouteParams<T>(schema: z.ZodType<T>): T {
  const params: unknown = useParams({ strict: false });
  return schema.parse(params);
}

/** A page, lazily loaded or not, as a route's component. */
function routePage(page: ComponentType): () => React.JSX.Element {
  const PageComponent = page;
  return function RoutePage() {
    return <PageComponent />;
  };
}

/**
 * Sends a retired URL to its new path with the query string and fragment
 * intact, replacing the history entry.
 */
function Moved({ to }: { readonly to: string }): React.JSX.Element {
  // `true` carries the current search and fragment over.
  return <Navigate to={to} search hash replace />;
}

function movedTo(to: string): () => React.JSX.Element {
  return function MovedRoute() {
    return <Moved to={to} />;
  };
}

// The whole URL space, in sidebar order. Every page renders inside the shell;
// a page that reads path parameters gets them parsed by `useRouteParams`.

const rootRoute = createRootRoute({
  component: () => <Shell groups={registry.navGroups} />,
  notFoundComponent: NotFoundPage,
});

function route<TPath extends string>(path: TPath) {
  return { getParentRoute: () => rootRoute, path } as const;
}

const homeRoute = createRoute({
  ...route("/"),
  validateSearch: homeSearch,
  component: routePage(Page.HomePage),
});
// Home absorbed the Overview page; its URL still resolves.
const overviewRoute = createRoute({
  ...route("/overview"),
  component: movedTo("/"),
});
const investigateRoute = createRoute({
  ...route("/investigate"),
  component: routePage(Page.InvestigatePage),
});
const clusterRoute = createRoute({
  ...route("/cluster"),
  validateSearch: clusterSearch,
  component: routePage(Page.ClusterPage),
});
const servicesRoute = createRoute({
  ...route("/services"),
  component: routePage(Page.ServicesPage),
});
const newServiceRoute = createRoute({
  ...route("/services/new"),
  component: routePage(Page.NewServicePage),
});
const serviceRoute = createRoute({
  ...route("/services/$id"),
  validateSearch: serviceSearch,
  component: function ServiceRoute() {
    const { id } = useRouteParams(IdParams);
    // A renamed service's old id still opens it.
    const alias = SERVICE_ALIASES[id];
    return alias === undefined ? (
      <Page.ServicePage id={id} />
    ) : (
      <Moved to={`/services/${alias}`} />
    );
  },
});
const monorepoRoute = createRoute({
  ...route("/monorepo"),
  validateSearch: rangeSearch,
  component: routePage(Page.MonorepoPage),
});
const codeReviewRoute = createRoute({
  ...route("/code-review"),
  validateSearch: rangeSearch,
  component: routePage(Page.CodeReviewPage),
});
const flowRoute = createRoute({
  ...route("/flow"),
  validateSearch: rangeSearch,
  component: routePage(Page.FlowPage),
});
// Flow lived at /delivery, the name of a different app; its URL still resolves.
const deliveryRoute = createRoute({
  ...route("/delivery"),
  component: movedTo("/flow"),
});
const renovateRoute = createRoute({
  ...route("/renovate"),
  validateSearch: renovateSearch,
  component: routePage(Page.RenovatePage),
});
const productRoute = createRoute({
  ...route("/product"),
  validateSearch: rangeSearch,
  component: routePage(Page.ProductPage),
});
const aiRoute = createRoute({
  ...route("/ai"),
  validateSearch: rangeSearch,
  component: routePage(Page.AiPage),
});
const maintenanceRoute = createRoute({
  ...route("/maintenance"),
  validateSearch: rangeSearch,
  component: routePage(Page.MaintenancePage),
});
const reviewRoute = createRoute({
  ...route("/review"),
  validateSearch: reviewSearch,
  component: routePage(Page.ReviewPage),
});
const reportsRoute = createRoute({
  ...route("/reports"),
  validateSearch: reportsSearch,
  component: routePage(Page.ReportsPage),
});
const reportRunRoute = createRoute({
  ...route("/reports/runs/$id"),
  validateSearch: reportDetailSearch,
  component: function ReportRunRoute() {
    const { id } = useRouteParams(IdParams);
    return <Page.ReportRunPage id={id} />;
  },
});
const digestRunRoute = createRoute({
  ...route("/reports/digests/$kind/$periodKey"),
  validateSearch: reportDetailSearch,
  component: function DigestRunRoute() {
    const { kind, periodKey } = useRouteParams(DigestParams);
    return <Page.DigestRunPage kind={kind} periodKey={periodKey} />;
  },
});
const incidentMailRoute = createRoute({
  ...route("/reports/mail/$id"),
  validateSearch: reportDetailSearch,
  component: function IncidentMailRoute() {
    const { id } = useRouteParams(IdParams);
    return <Page.IncidentMailPage id={id} />;
  },
});
const alertsRoute = createRoute({
  ...route("/alerts"),
  validateSearch: alertsSearch,
  component: routePage(Page.DashboardPage),
});
const alertRoute = createRoute({
  ...route("/alerts/$id"),
  component: function AlertRoute() {
    const { id } = useRouteParams(IdParams);
    return <Page.AlertDetailPage id={id} />;
  },
});
const houseRoute = createRoute({
  ...route("/house"),
  validateSearch: alertsSearch,
  component: routePage(Page.HousePage),
});
const historyRoute = createRoute({
  ...route("/history"),
  validateSearch: historySearch,
  component: routePage(Page.HistoryPage),
});
const systemRoute = createRoute({
  ...route("/system"),
  component: routePage(Page.SystemPage),
});
const theStormRoute = createRoute({
  ...route("/the-storm"),
  validateSearch: rangeSearch,
  component: routePage(Page.TheStormPage),
});
const promotionRoute = createRoute({
  ...route("/promotion"),
  validateSearch: promotionSearch,
  component: routePage(Page.PromotionPage),
});
const kitRoute = createRoute({
  ...route("/kit"),
  component: routePage(Page.KitPage),
});
const kitDetailRoute = createRoute({
  ...route("/kit/detail"),
  component: routePage(Page.KitDetailPage),
});

// Incidents: pages from `@shepherdjerred/incidents`.
const incidentsRoute = createRoute({
  ...route("/incidents"),
  validateSearch: incidentListSearch,
  component: routePage(IncidentsPages.OpenIncidentsPage),
});
const incidentMaintenanceRoute = createRoute({
  ...route("/incidents/maintenance"),
  validateSearch: incidentListSearch,
  component: routePage(IncidentsPages.MaintenancePage),
});
const incidentHistoryRoute = createRoute({
  ...route("/incidents/history"),
  validateSearch: incidentListSearch,
  component: routePage(IncidentsPages.IncidentHistoryPage),
});
const declareIncidentRoute = createRoute({
  ...route("/incidents/new"),
  component: routePage(IncidentsPages.DeclareIncidentPage),
});
const incidentRoute = createRoute({
  ...route("/incidents/$ref"),
  component: function IncidentRoute() {
    const { ref } = useRouteParams(IncidentParams);
    return (
      <>
        <div className="trk-toolbar">
          <Button
            variant="primary"
            onClick={() => {
              openQuickCreateIssue({
                teamKey: "AI",
                title: `[${ref}] Follow-up from incident ${ref}`,
                description: `Incident: **${ref}**\nHub link: ${APP_HOSTS.hub}/incidents/${ref}\n`,
                urgency: "high",
                impact: "high",
                labels: ["Bug"],
                contextLabel: `Incident ${ref}`,
              });
            }}
          >
            <PlusIcon aria-hidden="true" />
            Create linked issue
          </Button>
        </div>
        <IncidentsPages.IncidentDetailPage incidentRef={ref} />
      </>
    );
  },
});

// Traces.
const tracesRoute = createRoute({
  ...route("/traces"),
  validateSearch: tracesSearch,
  component: routePage(TracesListPage),
});
const traceRoute = createRoute({
  ...route("/traces/$traceId"),
  validateSearch: traceDetailSearch,
  component: function TraceRoute() {
    const { traceId } = useRouteParams(TraceParams);
    return <TraceDetailPage traceId={traceId} />;
  },
});

// Agents.
const agentsRoute = createRoute({
  ...route("/agents"),
  validateSearch: agentsFleetSearch,
  component: routePage(AgentsFleetPage),
});
const agentsArchiveRoute = createRoute({
  ...route("/agents/archive"),
  validateSearch: agentsArchiveSearch,
  component: routePage(AgentsArchivePage),
});
const agentDetailRoute = createRoute({
  ...route("/agents/$key"),
  validateSearch: agentDetailSearch,
  component: function AgentDetailRoute() {
    const { key } = useRouteParams(AgentParams);
    return <AgentDetailPage agentKey={key} />;
  },
});

// Brim.
const brimRoute = createRoute({
  ...route("/brim"),
  component: BrimOverviewPage,
});
const brimUsageRoute = createRoute({
  ...route("/brim/usage"),
  component: BrimUsagePage,
});
const brimSessionsRoute = createRoute({
  ...route("/brim/sessions"),
  component: BrimSessionsPage,
});
const brimSessionRoute = createRoute({
  ...route("/brim/sessions/$sessionId"),
  component: function BrimSessionRoute() {
    const { sessionId } = useRouteParams(SessionParams);
    return <BrimSessionPage sessionId={sessionId} />;
  },
});
const brimRequestRoute = createRoute({
  ...route("/brim/sessions/$sessionId/requests/$captureId"),
  component: function BrimRequestRoute() {
    const { sessionId, captureId } = useRouteParams(CaptureParams);
    return <BrimRequestPage sessionId={sessionId} captureId={captureId} />;
  },
});
const brimPrioritiesRoute = createRoute({
  ...route("/brim/priorities"),
  component: BrimPrioritiesPage,
});

// LLM Console.
const llmOverviewRoute = createRoute({
  ...route("/llm"),
  component: routePage(LlmOverviewPage),
});
const llmTracesRoute = createRoute({
  ...route("/llm/traces"),
  validateSearch: llmTracesSearch,
  component: routePage(LlmTracesPage),
});
const llmPoliciesRoute = createRoute({
  ...route("/llm/policies"),
  component: routePage(LlmPoliciesPage),
});
const llmSpendRoute = createRoute({
  ...route("/llm/spend"),
  component: routePage(LlmSpendPage),
});

// Security: pages from `@shepherdjerred/security`.
const securityRoutes = createSecurityRoutes(() => rootRoute);

// Experiments: served only once the service is configured; until then its
// URLs are not found, as any other unknown path.
function experimentsPage(page: ComponentType): () => React.JSX.Element {
  const PageComponent = experimentsEnabled ? page : NotFoundPage;
  return function ExperimentsRoute() {
    return <PageComponent />;
  };
}
const experimentsRoute = createRoute({
  ...route("/experiments"),
  validateSearch: experimentsListSearch,
  component: experimentsPage(ExperimentsListPage),
});
const newExperimentRoute = createRoute({
  ...route("/experiments/new"),
  component: experimentsPage(NewExperimentPage),
});
const experimentRoute = createRoute({
  ...route("/experiments/$id"),
  component: function ExperimentRoute() {
    const { id } = useRouteParams(IdParams);
    return experimentsEnabled ? (
      <ExperimentDetailPage id={id} />
    ) : (
      <NotFoundPage />
    );
  },
});

export const routeTree = rootRoute.addChildren([
  homeRoute,
  overviewRoute,
  investigateRoute,
  clusterRoute,
  servicesRoute,
  newServiceRoute,
  serviceRoute,
  monorepoRoute,
  codeReviewRoute,
  flowRoute,
  deliveryRoute,
  renovateRoute,
  productRoute,
  aiRoute,
  maintenanceRoute,
  reviewRoute,
  reportsRoute,
  reportRunRoute,
  digestRunRoute,
  incidentMailRoute,
  alertsRoute,
  alertRoute,
  houseRoute,
  historyRoute,
  systemRoute,
  theStormRoute,
  promotionRoute,
  kitRoute,
  kitDetailRoute,
  incidentsRoute,
  incidentMaintenanceRoute,
  incidentHistoryRoute,
  declareIncidentRoute,
  incidentRoute,
  tracesRoute,
  traceRoute,
  agentsRoute,
  agentsArchiveRoute,
  agentDetailRoute,
  brimRoute,
  brimUsageRoute,
  brimSessionsRoute,
  brimSessionRoute,
  brimRequestRoute,
  brimPrioritiesRoute,
  llmOverviewRoute,
  llmTracesRoute,
  llmPoliciesRoute,
  llmSpendRoute,
  ...securityRoutes,
  experimentsRoute,
  newExperimentRoute,
  experimentRoute,
]);

/**
 * Hub's router: the static route tree above, URL values read and written as
 * plain text (no JSON on top of the query string, so `?q=1234` stays text and
 * a string is written back unquoted), the window scrolled to the top on a new
 * page and restored on Back, and focus moved to the new page's title.
 */
export function createHubRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    scrollRestoration: true,
    defaultErrorComponent: RouteError,
    ...(history === undefined ? {} : { history }),
  });
  checkNavTargets(registry, new Set(Object.keys(router.routesByPath)));
  focusOnNavigate(router);
  return router;
}
