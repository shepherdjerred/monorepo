import { State } from "@shepherdjerred/console-ui";
import { createElement } from "react";
import {
  ActivityIcon,
  BotIcon,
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
  // Entries without a `group` sit under the module title, "Ops".
  nav: [
    { label: "Home", icon: HouseIcon, path: "" },
    {
      label: "Investigate",
      icon: SearchIcon,
      path: "investigate",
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
    { label: "Cluster", icon: CpuIcon, path: "cluster" },
    { label: "Services", icon: BoxesIcon, path: "services" },
    { label: "Monorepo", icon: FolderGit2Icon, path: "monorepo" },
    {
      label: "Code review",
      icon: GitPullRequestIcon,
      path: "code-review",
      keywords: ["code review", "providers", "coderabbit", "review pool"],
    },
    // "Flow", not "Delivery": Delivery is the separate release app.
    { label: "Flow", icon: GitPullRequestIcon, path: "flow" },
    { label: "Renovate", icon: RefreshCwIcon, path: "renovate" },
    { label: "Product", icon: TrendingUpIcon, path: "product" },
    { label: "AI", icon: BotIcon, path: "ai" },
    { label: "Maintenance", icon: WrenchIcon, path: "maintenance" },
    { label: "Review", icon: CalendarRangeIcon, path: "review" },
    {
      label: "Reports",
      icon: MailIcon,
      path: "reports",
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
      label: "Active",
      title: "Active alerts",
      group: "Alerts",
      icon: ActivityIcon,
      path: "alerts",
    },
    {
      label: "House",
      group: "Alerts",
      icon: HouseIcon,
      path: "house",
      keywords: ["house", "chores", "home", "pets", "vacuum", "litter"],
    },
    { label: "History", group: "Alerts", icon: HistoryIcon, path: "history" },
    { label: "System", group: "Alerts", icon: ServerCogIcon, path: "system" },
    {
      label: "Overview",
      title: "The Storm overview",
      group: "The Storm",
      icon: Gamepad2Icon,
      path: "the-storm",
    },
    {
      label: "Promotion",
      group: "The Storm",
      icon: MegaphoneIcon,
      path: "promotion",
    },
  ],
  commands: coreCommands,
  search: coreSearch,
  homeCards: [{ id: "overview", card: OpsHomeOverview }],
};
