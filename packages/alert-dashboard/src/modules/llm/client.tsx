import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import {
  createRoute,
  Navigate,
  type AnyRootRoute,
} from "@tanstack/react-router";
import {
  ActivityIcon,
  BoxesIcon,
  CpuIcon,
  DollarSignIcon,
  KeyRoundIcon,
  MonitorIcon,
  WaypointsIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import type { ClientModule } from "#client/platform/module.ts";

import { llmPaletteSearch } from "./palette/palette.ts";
import {
  aliasSelection,
  keySelection,
  llmWorkbenchSearch,
} from "./workbench/search.ts";

const LlmOverviewPage = queryComponent("hub-llm:LlmOverviewPage", async () => {
  const mod = await import("./overview-page.tsx");
  return { default: mod.LlmOverviewPage };
});

const LlmTracesPage = queryComponent("hub-llm:LlmTracesPage", async () => {
  const mod = await import("./traces-page.tsx");
  return { default: mod.LlmTracesPage };
});

const LlmPoliciesPage = queryComponent("hub-llm:LlmPoliciesPage", async () => {
  const mod = await import("./policies-page.tsx");
  return { default: mod.LlmPoliciesPage };
});

const LlmSpendPage = queryComponent("hub-llm:LlmSpendPage", async () => {
  const mod = await import("./spend-page.tsx");
  return { default: mod.LlmSpendPage };
});

const LlmModelsPage = queryComponent("hub-llm:LlmModelsPage", async () => {
  const mod = await import("./models/models-page.tsx");
  return { default: mod.LlmModelsPage };
});

const LlmFleetPage = queryComponent("hub-llm:LlmFleetPage", async () => {
  const mod = await import("./fleet/fleet-page.tsx");
  return { default: mod.LlmFleetPage };
});

function llmPage(page: ComponentType): () => React.JSX.Element {
  const PageComponent = page;
  return function LlmRoutePage() {
    return <PageComponent />;
  };
}

/** Sends a retired Brim URL to the page that replaced it, search and fragment intact. */
function retiredBrim(to: string): () => React.JSX.Element {
  return () => <Navigate to={to} search hash replace />;
}

export function createLlmRoutes<TRoot extends AnyRootRoute>(
  getParentRoute: () => TRoot,
) {
  return [
    createRoute({
      getParentRoute,
      path: "/llm",
      validateSearch: llmWorkbenchSearch,
      component: llmPage(LlmOverviewPage),
    }),
    createRoute({
      getParentRoute,
      path: "/llm/traces",
      validateSearch: llmWorkbenchSearch,
      component: llmPage(LlmTracesPage),
    }),
    createRoute({
      getParentRoute,
      path: "/llm/policies",
      validateSearch: llmWorkbenchSearch,
      component: llmPage(LlmPoliciesPage),
    }),
    createRoute({
      getParentRoute,
      path: "/llm/spend",
      validateSearch: llmWorkbenchSearch,
      component: llmPage(LlmSpendPage),
    }),
    // Old ids name Brim's own archive, so a session or request opens the list.
    createRoute({
      getParentRoute,
      path: "/brim/sessions/$",
      component: retiredBrim("/llm/traces"),
    }),
    createRoute({
      getParentRoute,
      path: "/brim/usage",
      component: retiredBrim("/llm/spend"),
    }),
    createRoute({
      getParentRoute,
      path: "/brim/$",
      component: retiredBrim("/llm"),
    }),
    createRoute({
      getParentRoute,
      path: "/llm/models",
      validateSearch: llmWorkbenchSearch,
      component: llmPage(LlmModelsPage),
    }),
    createRoute({
      getParentRoute,
      path: "/llm/fleet",
      validateSearch: llmWorkbenchSearch,
      component: llmPage(LlmFleetPage),
    }),
  ] as const;
}

export const llmClientModule: ClientModule = {
  id: "llm",
  title: "LLM Console",
  icon: CpuIcon,
  basePath: "/llm",
  nav: [
    {
      group: "AI & Agents",
      label: "LLM Console",
      title: "LLM Console",
      path: "",
      icon: CpuIcon,
      sidebarOrder: 20,
      keywords: [
        "llm",
        "gateway",
        "quotas",
        "keys",
        "budgets",
        "traces",
        "telemetry",
        "spend",
      ],
    },
  ],
  commands: [
    {
      id: "overview",
      label: "LLM Console: Overview",
      icon: ActivityIcon,
      keywords: ["llm", "quotas", "herdr", "command center"],
      run: ({ navigate }) => {
        navigate("/llm");
      },
    },
    {
      id: "traces",
      label: "LLM Console: Traces & Sessions",
      icon: WaypointsIcon,
      keywords: ["llm", "traces", "trajectories", "tempo", "archive"],
      run: ({ navigate }) => {
        navigate("/llm/traces");
      },
    },
    {
      id: "policies",
      label: "LLM Console: Keys & Routing",
      icon: KeyRoundIcon,
      keywords: ["llm", "virtual keys", "budgets", "aliases", "kill-switch"],
      run: ({ navigate }) => {
        navigate("/llm/policies");
      },
    },
    {
      id: "spend",
      label: "LLM Console: Spend & Billing",
      icon: DollarSignIcon,
      keywords: ["llm", "spend", "billing", "reconciliation", "cost"],
      run: ({ navigate }) => {
        navigate("/llm/spend");
      },
    },
    {
      id: "models",
      label: "LLM Console: Models & Prices",
      icon: BoxesIcon,
      keywords: ["llm", "catalog", "pricing", "unmapped"],
      run: ({ navigate }) => {
        navigate("/llm/models");
      },
    },
    {
      id: "fleet",
      label: "LLM Console: Fleet",
      icon: MonitorIcon,
      keywords: ["llm", "hosts", "harness", "proxy", "certificate", "parity"],
      run: ({ navigate }) => {
        navigate("/llm/fleet");
      },
    },
    {
      id: "new-key",
      label: "LLM Console: New virtual key",
      icon: KeyRoundIcon,
      keywords: ["llm", "create", "issue", "api key"],
      run: ({ navigate }) => {
        navigate(`/llm/policies?selected=${keySelection(null)}`);
      },
    },
    {
      id: "new-alias",
      label: "LLM Console: New model alias",
      icon: WaypointsIcon,
      keywords: ["llm", "create", "route", "fallback"],
      run: ({ navigate }) => {
        navigate(`/llm/policies?selected=${aliasSelection(null)}`);
      },
    },
    {
      id: "errors",
      label: "LLM Console: Failed requests",
      icon: ActivityIcon,
      keywords: ["llm", "errors", "4xx", "5xx", "429"],
      run: ({ navigate }) => {
        navigate("/llm/traces?view=flat&status=error");
      },
    },
  ],
  search: llmPaletteSearch,
};
