import type { FleetOverview } from "@shepherdjerred/browser/fleet-contract";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { createRoute, type AnyRootRoute } from "@tanstack/react-router";
import { GlobeIcon } from "lucide-react";

import type {
  ClientModule,
  ModuleSearch,
  ModuleSearchResult,
} from "#client/platform/module.ts";

import { browsersFleetSearch, browsersTrpcClient } from "./api.ts";

const BrowsersFleetPage = queryComponent(
  "hub-browsers:BrowsersFleetPage",
  async () => {
    const mod = await import("./fleet-page.tsx");
    return { default: mod.BrowsersFleetPageView };
  },
);

const BrowserReportPage = queryComponent(
  "hub-browsers:BrowserReportPage",
  async () => {
    const mod = await import("./report-page.tsx");
    return { default: mod.BrowserReportPageView };
  },
);

export function createBrowserRoutes(getParentRoute: () => AnyRootRoute) {
  return [
    createRoute({
      getParentRoute,
      path: "/browsers",
      validateSearch: browsersFleetSearch,
      component: () => <BrowsersFleetPage />,
    }),
    createRoute({
      getParentRoute,
      path: "/browsers/reports/$reportId",
      component: () => <BrowserReportPage />,
    }),
  ];
}

export function createBrowsersPaletteSearch(
  fetchOverview: (signal: AbortSignal) => Promise<FleetOverview>,
): ModuleSearch {
  return async (query, signal) => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed === "") return [];
    let overview: FleetOverview;
    try {
      overview = await fetchOverview(signal);
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      return [];
    }
    const results: ModuleSearchResult[] = [];
    for (const host of overview.hosts) {
      if (host.host.toLowerCase().includes(trimmed)) {
        results.push({
          id: `browser-host-${host.host}`,
          group: "Browsers",
          label: `${host.host} (${host.kind})`,
          detail: `${String(host.sessions.length)} sessions · ${String(host.tabs.length)} tabs`,
          to: `/browsers?host=${encodeURIComponent(host.host)}`,
        });
      }
      for (const session of host.sessions) {
        const label = session.profileName ?? session.agentId ?? session.id;
        if (
          label.toLowerCase().includes(trimmed) ||
          session.id.toLowerCase().includes(trimmed) ||
          session.scope.toLowerCase().includes(trimmed)
        ) {
          results.push({
            id: `browser-session-${session.id}`,
            group: "Browsers",
            label,
            detail: `${host.host} · ${session.scope}`,
            to: `/browsers?q=${encodeURIComponent(session.id)}&tab=sessions`,
          });
        }
      }
    }
    return results.slice(0, 8);
  };
}

export const browsersPaletteSearch: ModuleSearch = createBrowsersPaletteSearch(
  (signal) => browsersTrpcClient.fleet.overview.query(undefined, { signal }),
);

export const browsersClientModule: ClientModule = {
  id: "browsers",
  title: "Browsers",
  icon: GlobeIcon,
  basePath: "/browsers",
  nav: [
    {
      group: "AI & Agents",
      label: "Browsers",
      title: "Browsers",
      path: "",
      icon: GlobeIcon,
      sidebarOrder: 30,
      keywords: [
        "browser",
        "chromium",
        "patchright",
        "tabs",
        "sessions",
        "profiles",
        "extensions",
        "idpi",
        "failures",
        "screenshots",
      ],
    },
  ],
  commands: [
    {
      id: "fleet",
      label: "Open browser fleet",
      icon: GlobeIcon,
      keywords: ["browsers", "chromium", "sessions", "tabs", "profiles"],
      run: ({ navigate }) => {
        navigate("/browsers");
      },
    },
    {
      id: "failures",
      label: "Open browser failures",
      icon: GlobeIcon,
      keywords: ["browsers", "failure", "report", "screenshot", "debug"],
      run: ({ navigate }) => {
        navigate("/browsers?tab=failures");
      },
    },
  ],
  search: browsersPaletteSearch,
};
