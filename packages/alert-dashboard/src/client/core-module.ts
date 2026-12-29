import { State } from "@shepherdjerred/console-ui";
import { createElement } from "react";
import {
  ActivityIcon,
  BoxesIcon,
  CalendarRangeIcon,
  CpuIcon,
  FolderGit2Icon,
  Gamepad2Icon,
  GaugeIcon,
  GitPullRequestIcon,
  HistoryIcon,
  HouseIcon,
  MailIcon,
  MegaphoneIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerCogIcon,
  TrendingUpIcon,
  WrenchIcon,
} from "lucide-react";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

import { coreCommands, coreSearch } from "./core-palette.ts";
import { CORE_MODULE_ID, type ClientModule } from "./platform/module.ts";

// Home's ops card: its own chunk, with its own loading state.
const OpsHomeOverview = queryComponent(
  "hub:OpsHomeOverview",
  async () => {
    const module = await import("./ops/home-overview.tsx");
    return { default: module.OpsHomeOverview };
  },
  () => createElement(State, { kind: "loading", children: "Loading…" }),
);

/**
 * Ops and the alert ledger: the pages that predate the module platform. They
 * stay in the layered `src/client` tree and keep their root-level URLs, which
 * is why this is the only module with an empty `basePath`. Their routes are
 * in the static route tree (`router.tsx`).
 */
export const coreModule: ClientModule = {
  id: CORE_MODULE_ID,
  title: "Ops",
  icon: GaugeIcon,
  basePath: "",
  nav: [
    // Overview
    {
      label: "Home",
      group: "Overview",
      icon: HouseIcon,
      path: "",
      sidebarOrder: 10,
    },
    {
      label: "Investigate",
      group: "Overview",
      icon: SearchIcon,
      path: "investigate",
      sidebarOrder: 20,
      keywords: [
        "promql",
        "logql",
        "traceql",
        "metrics",
        "logs",
        "traces",
        "grafana",
      ],
    },

    // Operations
    {
      label: "Alerts",
      title: "Active alerts",
      group: "Operations",
      icon: ActivityIcon,
      path: "alerts",
      sidebarOrder: 10,
    },
    {
      label: "Reports",
      group: "Operations",
      icon: MailIcon,
      path: "reports",
      sidebarOrder: 30,
      keywords: [
        "reports",
        "emails",
        "mail",
        "digests",
        "deadlinks",
        "vulnerabilities",
        "lychee",
        "trivy",
      ],
    },
    {
      label: "Maintenance",
      group: "Operations",
      icon: WrenchIcon,
      path: "maintenance",
      sidebarOrder: 40,
    },
    {
      label: "System",
      group: "Operations",
      icon: ServerCogIcon,
      path: "system",
      sidebarOrder: 50,
    },

    // Engineering
    // "Flow", not "Delivery": Delivery is the separate release app.
    {
      label: "Flow",
      group: "Engineering",
      icon: GitPullRequestIcon,
      path: "flow",
      sidebarOrder: 10,
    },
    {
      label: "Renovate",
      group: "Engineering",
      icon: RefreshCwIcon,
      path: "renovate",
      sidebarOrder: 30,
    },
    {
      label: "Code review",
      group: "Engineering",
      icon: MessageSquareIcon,
      path: "code-review",
      sidebarOrder: 40,
      keywords: ["code review", "providers", "coderabbit", "review pool"],
    },
    {
      label: "Monorepo",
      group: "Engineering",
      icon: FolderGit2Icon,
      path: "monorepo",
      sidebarOrder: 50,
    },

    // Security & Storm
    {
      label: "The Storm",
      title: "The Storm overview",
      group: "Security & Storm",
      icon: Gamepad2Icon,
      path: "the-storm",
      sidebarOrder: 20,
    },
    {
      label: "Promotion",
      group: "Security & Storm",
      icon: MegaphoneIcon,
      path: "promotion",
      sidebarOrder: 30,
    },

    // Secondary pages: omitted from the 5-group sidebar, kept in ⌘K palette and routes.
    {
      label: "Cluster",
      group: "Operations",
      icon: CpuIcon,
      path: "cluster",
      sidebar: false,
    },
    {
      label: "Services",
      group: "Overview",
      icon: BoxesIcon,
      path: "services",
      sidebar: false,
    },
    {
      label: "Product",
      group: "Overview",
      icon: TrendingUpIcon,
      path: "product",
      sidebar: false,
    },
    {
      label: "Review",
      group: "Engineering",
      icon: CalendarRangeIcon,
      path: "review",
      sidebar: false,
    },
    {
      label: "House",
      group: "Operations",
      icon: HouseIcon,
      path: "house",
      sidebar: false,
      keywords: ["house", "chores", "home", "pets", "vacuum", "litter"],
    },
    {
      label: "History",
      group: "Operations",
      icon: HistoryIcon,
      path: "history",
      sidebar: false,
    },
  ],
  commands: coreCommands,
  search: coreSearch,
  homeCards: [{ id: "overview", card: OpsHomeOverview }],
};
