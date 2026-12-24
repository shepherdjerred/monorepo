import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import {
  createRoute,
  Navigate,
  type AnyRootRoute,
} from "@tanstack/react-router";
import {
  ActivityIcon,
  CpuIcon,
  DollarSignIcon,
  KeyRoundIcon,
  WaypointsIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import { z } from "zod";

import type {
  ClientModule,
  ModuleSearch,
  ModuleSearchResult,
} from "#client/platform/module.ts";

import { fetchLlmJson } from "./api.ts";
import {
  ModelAliasSchema,
  TraceArchiveRowSchema,
  TraceIdParamSchema,
  VirtualKeyRecordSchema,
} from "./schema.ts";
import { llmWorkbenchSearch } from "./workbench/search.ts";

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
  ] as const;
}

export const llmPaletteSearch: ModuleSearch = async (query, signal) => {
  const trimmed = query.trim();
  if (trimmed === "") {
    return [];
  }
  const needle = trimmed.toLowerCase();
  const results: ModuleSearchResult[] = [];

  if (TraceIdParamSchema.safeParse(trimmed).success) {
    results.push({
      id: `trace-jump-${trimmed}`,
      group: "LLM Console",
      label: `Inspect LLM trace ${trimmed.slice(0, 12)}…`,
      detail: "Open in Traces & Sessions",
      to: `/llm/traces?traceId=${encodeURIComponent(trimmed)}`,
    });
  }

  try {
    const [keys, aliases, traces] = await Promise.all([
      fetchLlmJson("/keys", z.array(VirtualKeyRecordSchema), signal),
      fetchLlmJson("/aliases", z.array(ModelAliasSchema), signal),
      fetchLlmJson("/traces?limit=40", z.array(TraceArchiveRowSchema), signal),
    ]);

    for (const keyRecord of keys) {
      if (
        keyRecord.name.toLowerCase().includes(needle) ||
        keyRecord.workload.toLowerCase().includes(needle)
      ) {
        results.push({
          id: `key-${keyRecord.id}`,
          group: "LLM Keys & Policies",
          label: keyRecord.name,
          detail: `${keyRecord.workload} · ${keyRecord.key_prefix}`,
          to: "/llm/policies",
        });
      }
    }

    for (const alias of aliases) {
      if (
        alias.alias.toLowerCase().includes(needle) ||
        alias.target_model.toLowerCase().includes(needle)
      ) {
        results.push({
          id: `alias-${alias.alias}`,
          group: "LLM Aliases",
          label: alias.alias,
          detail: `${alias.target_provider}/${alias.target_model}`,
          to: "/llm/policies",
        });
      }
    }

    for (const trace of traces.slice(0, 20)) {
      if (
        trace.caller.toLowerCase().includes(needle) ||
        trace.model.toLowerCase().includes(needle) ||
        trace.provider.toLowerCase().includes(needle) ||
        trace.trace_id.toLowerCase().includes(needle)
      ) {
        results.push({
          id: `trace-${trace.trace_id}-${trace.span_id}`,
          group: "LLM Traces",
          label: `${trace.caller} · ${trace.provider}/${trace.model}`,
          detail: `${trace.billing_mode.toUpperCase()} · ${trace.host}`,
          to: `/llm/traces?traceId=${encodeURIComponent(trace.trace_id)}`,
        });
      }
    }
  } catch (error: unknown) {
    if (signal.aborted) {
      throw error;
    }
    return results;
  }

  return results.slice(0, 10);
};

export const llmClientModule: ClientModule = {
  id: "llm",
  title: "LLM Console",
  icon: CpuIcon,
  basePath: "/llm",
  nav: [
    {
      group: "Ops",
      label: "LLM Console",
      title: "LLM Console",
      path: "",
      icon: CpuIcon,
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
  ],
  search: llmPaletteSearch,
};
