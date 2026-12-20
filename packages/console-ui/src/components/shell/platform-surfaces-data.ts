export type PlatformIconKey =
  | "activity"
  | "alert-octagon"
  | "bar-chart-3"
  | "beaker"
  | "bell-ring"
  | "bot"
  | "chart-line"
  | "clapperboard"
  | "cpu"
  | "flag"
  | "flask-conical"
  | "git-branch"
  | "hammer"
  | "hard-drive"
  | "house"
  | "layout-grid"
  | "link"
  | "list-todo"
  | "mail"
  | "notebook-pen"
  | "package"
  | "presentation"
  | "refresh-cw"
  | "rocket"
  | "rss"
  | "shield"
  | "workflow";

export type HubModuleSurface = {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly icon: PlatformIconKey;
};

export type OperatorConsoleSurface = {
  readonly id: string;
  readonly label: string;
  readonly mark: string;
  readonly icon: PlatformIconKey;
  readonly serviceId: string;
  readonly host: string;
  readonly primaryRail: boolean;
  readonly hasStandaloneConsole: boolean;
  readonly errorsProjectSlug: string | null;
};

export type PersonalAppSurface = {
  readonly id: string;
  readonly label: string;
  readonly mark: string;
  readonly icon: PlatformIconKey;
  readonly serviceId: string;
  readonly host: string;
};

export type ExternalToolSurface = {
  readonly id: string;
  readonly label: string;
  readonly icon: PlatformIconKey;
  readonly host: string;
};

export type PlatformSurfaces = {
  readonly hubModules: readonly HubModuleSurface[];
  readonly operatorConsoles: readonly OperatorConsoleSurface[];
  readonly personalApps: readonly PersonalAppSurface[];
  readonly externalTools: readonly ExternalToolSurface[];
};

/**
 * Default tailnet platform surfaces matching `@shepherdjerred/ops-model`'s
 * `PLATFORM_SURFACES`, kept DOM- and React-free so Node-only tests can assert
 * lockstep parity without pulling JSX.
 */
export const DEFAULT_PLATFORM_SURFACES: PlatformSurfaces = {
  hubModules: [
    { id: "core", label: "Home", path: "/", icon: "layout-grid" },
    { id: "merge", label: "Merge", path: "/merge", icon: "workflow" },
    {
      id: "incidents",
      label: "Incidents",
      path: "/incidents",
      icon: "alert-octagon",
    },
    { id: "traces", label: "Traces", path: "/traces", icon: "activity" },
    { id: "agents", label: "Agents", path: "/agents", icon: "bot" },
    { id: "brim", label: "Brim", path: "/brim", icon: "cpu" },
    { id: "security", label: "Security", path: "/security", icon: "shield" },
    {
      id: "experiments",
      label: "Experiments",
      path: "/experiments",
      icon: "beaker",
    },
  ],
  operatorConsoles: [
    {
      id: "hub",
      label: "Hub",
      mark: "H",
      icon: "layout-grid",
      serviceId: "ops-dashboard",
      host: "https://hub.tailnet-1a49.ts.net",
      primaryRail: true,
      hasStandaloneConsole: true,
      errorsProjectSlug: "hub",
    },
    {
      id: "tracker",
      label: "Tracker",
      mark: "Tr",
      icon: "list-todo",
      serviceId: "tracker",
      host: "https://tracker.tailnet-1a49.ts.net",
      primaryRail: true,
      hasStandaloneConsole: true,
      errorsProjectSlug: "tracker",
    },
    {
      id: "delivery",
      label: "Delivery",
      mark: "Dl",
      icon: "rocket",
      serviceId: "delivery",
      host: "https://delivery.tailnet-1a49.ts.net",
      primaryRail: true,
      hasStandaloneConsole: true,
      errorsProjectSlug: "delivery",
    },
    {
      id: "errors",
      label: "Errors",
      mark: "Er",
      icon: "alert-octagon",
      serviceId: "errors",
      host: "https://errors.tailnet-1a49.ts.net",
      primaryRail: true,
      hasStandaloneConsole: true,
      errorsProjectSlug: null,
    },
    {
      id: "flags",
      label: "Flags",
      mark: "Fl",
      icon: "flag",
      serviceId: "flags",
      host: "https://flags.tailnet-1a49.ts.net",
      primaryRail: true,
      hasStandaloneConsole: true,
      errorsProjectSlug: "flags",
    },
    {
      id: "analytics",
      label: "Analytics",
      mark: "An",
      icon: "bar-chart-3",
      serviceId: "analytics",
      host: "https://analytics.tailnet-1a49.ts.net",
      primaryRail: true,
      hasStandaloneConsole: true,
      errorsProjectSlug: "analytics",
    },
    {
      id: "artifacts",
      label: "Artifacts",
      mark: "Ar",
      icon: "presentation",
      serviceId: "artifacts",
      host: "https://artifacts.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "artifacts",
    },
    {
      id: "test-engine",
      label: "Test Engine",
      mark: "Te",
      icon: "flask-conical",
      serviceId: "test-engine",
      host: "https://tests.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "test-engine",
    },
    {
      id: "mail",
      label: "Mail",
      mark: "Ml",
      icon: "mail",
      serviceId: "outbound-mail",
      host: "https://mail.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "mail",
    },
    {
      id: "feeds",
      label: "Feeds",
      mark: "Fd",
      icon: "rss",
      serviceId: "feeds",
      host: "https://feeds.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "feeds",
    },
    {
      id: "golink",
      label: "Go links",
      mark: "Go",
      icon: "link",
      serviceId: "golink",
      host: "https://go.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "golink",
    },
    {
      id: "charts",
      label: "Charts",
      mark: "Ch",
      icon: "package",
      serviceId: "charts",
      host: "https://charts.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "charts",
    },
    {
      id: "ci-cache",
      label: "CI cache",
      mark: "Cc",
      icon: "hard-drive",
      serviceId: "ci-cache",
      host: "https://ci-cache.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "ci-cache",
    },
    {
      id: "agents",
      label: "Agents",
      mark: "Ag",
      icon: "bot",
      serviceId: "agents",
      host: "https://agents.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "agents",
    },
    {
      id: "experiments",
      label: "Experiments",
      mark: "Ex",
      icon: "beaker",
      serviceId: "experiments",
      host: "https://experiments.tailnet-1a49.ts.net",
      primaryRail: false,
      hasStandaloneConsole: true,
      errorsProjectSlug: "experiments",
    },
  ],
  personalApps: [
    {
      id: "media",
      label: "Media",
      mark: "Md",
      icon: "clapperboard",
      serviceId: "streambot",
      host: "https://media.tailnet-1a49.ts.net",
    },
    {
      id: "tasknotes",
      label: "TaskNotes",
      mark: "Tn",
      icon: "notebook-pen",
      serviceId: "tasknotes-server",
      host: "https://tasknotes.tailnet-1a49.ts.net",
    },
  ],
  externalTools: [
    {
      id: "grafana",
      label: "Grafana",
      icon: "chart-line",
      host: "https://grafana.tailnet-1a49.ts.net",
    },
    {
      id: "argocd",
      label: "Argo CD",
      icon: "refresh-cw",
      host: "https://argocd.tailnet-1a49.ts.net",
    },
    {
      id: "temporal",
      label: "Temporal",
      icon: "workflow",
      host: "https://temporal-ui.tailnet-1a49.ts.net",
    },
    {
      id: "woodpecker",
      label: "Woodpecker",
      icon: "hammer",
      host: "https://woodpecker.sjer.red",
    },
    {
      id: "prometheus",
      label: "Prometheus",
      icon: "activity",
      host: "https://prometheus.tailnet-1a49.ts.net",
    },
    {
      id: "alertmanager",
      label: "Alertmanager",
      icon: "bell-ring",
      host: "https://alertmanager.tailnet-1a49.ts.net",
    },
    {
      id: "homeassistant",
      label: "Home Assistant",
      icon: "house",
      host: "https://homeassistant.tailnet-1a49.ts.net",
    },
    {
      id: "github",
      label: "GitHub",
      icon: "git-branch",
      host: "https://github.com/shepherdjerred/monorepo",
    },
  ],
};
