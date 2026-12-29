import type { DiscoverHit } from "@shepherdjerred/agents/contract";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { ArchiveIcon, BotIcon } from "lucide-react";

import type {
  ClientModule,
  ModuleSearch,
  ModuleSearchResult,
} from "#client/platform/module.ts";

import { agentsTrpcClient } from "./api.ts";

export const AgentsFleetPage = queryComponent(
  "hub-agents:AgentsFleetPage",
  async () => {
    const mod = await import("./fleet-page.tsx");
    return { default: mod.AgentsFleetPageView };
  },
);

export const AgentsGraphPage = queryComponent(
  "hub-agents:AgentsGraphPage",
  async () => {
    const mod = await import("./graph-page.tsx");
    return { default: mod.AgentsGraphPageView };
  },
);

export const AgentsArchivePage = queryComponent(
  "hub-agents:AgentsArchivePage",
  async () => {
    const mod = await import("./archive-page.tsx");
    return { default: mod.AgentsArchivePageView };
  },
);

export const AgentDetailPage = queryComponent(
  "hub-agents:AgentDetailPage",
  async () => {
    const mod = await import("./detail-page.tsx");
    return { default: mod.AgentDetailPageView };
  },
);

function routeForHit(hit: DiscoverHit): string {
  if (hit.agentKey === null) {
    return `/agents/archive?q=${encodeURIComponent(hit.ref ?? hit.title)}`;
  }
  const base = `/agents/${encodeURIComponent(hit.agentKey)}`;
  switch (hit.kind) {
    case "transcript": {
      return `${base}?tab=transcript`;
    }
    case "plan": {
      return hit.ref === null
        ? `${base}?tab=plans`
        : `${base}?tab=plans&planId=${encodeURIComponent(hit.ref)}`;
    }
    case "worktree": {
      return `${base}?tab=worktrees`;
    }
    case "link": {
      return `${base}?tab=links`;
    }
    case "active_agent":
    case "historical_agent": {
      return base;
    }
  }
}

function groupForHit(hit: DiscoverHit): string {
  return hit.kind === "active_agent" || hit.kind === "historical_agent"
    ? "Agents"
    : "Agent links & archive";
}

export function createAgentsPaletteSearch(
  discover: (
    query: string,
    signal: AbortSignal,
  ) => Promise<{ readonly hits: readonly DiscoverHit[] }>,
): ModuleSearch {
  return async (query, signal) => {
    const trimmed = query.trim();
    if (trimmed === "") return [];
    let response: { readonly hits: readonly DiscoverHit[] };
    try {
      response = await discover(trimmed, signal);
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      // Do not fail Hub's global palette search when Agents is unconfigured or offline.
      return [];
    }
    return response.hits.slice(0, 8).map<ModuleSearchResult>((hit) => {
      const detail = hit.subtitle ?? hit.excerpt;
      return {
        id: `${hit.kind}-${hit.id}`,
        group: groupForHit(hit),
        label: hit.title,
        ...(detail === null ? {} : { detail }),
        to: routeForHit(hit),
      };
    });
  };
}

export const agentsPaletteSearch: ModuleSearch = createAgentsPaletteSearch(
  (query, signal) =>
    agentsTrpcClient.agents.discover.query(
      {
        query,
        includeTranscripts: true,
        includeHistorical: true,
        limit: 8,
      },
      { signal },
    ),
);

export const agentsClientModule: ClientModule = {
  id: "agents",
  title: "Agents",
  icon: BotIcon,
  basePath: "/agents",
  nav: [
    {
      group: "AI & Agents",
      label: "Agents",
      title: "Agents",
      path: "",
      icon: BotIcon,
      sidebarOrder: 10,
      keywords: [
        "fleet",
        "sessions",
        "worktrees",
        "plans",
        "herdr",
        "transcripts",
        "registry",
      ],
    },
  ],
  commands: [
    {
      id: "fleet",
      label: "Open agent fleet",
      icon: BotIcon,
      keywords: ["agents", "active", "macbook", "karpathy"],
      run: ({ navigate }) => {
        navigate("/agents");
      },
    },
    {
      id: "archive",
      label: "Search agent archive",
      icon: ArchiveIcon,
      keywords: ["discover", "transcripts", "plans", "worktrees", "links"],
      run: ({ navigate }) => {
        navigate("/agents/archive");
      },
    },
  ],
  search: agentsPaletteSearch,
};
