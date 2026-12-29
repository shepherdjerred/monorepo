import {
  createShortcutRegistry,
  type PaletteCommand,
  type PaletteSections,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import type {
  EvalSuiteSummary,
  FlakyTestRow,
  RunSummaryRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ClockIcon,
  FlaskConicalIcon,
  HouseIcon,
  LayersIcon,
  PieChartIcon,
  type LucideIcon,
} from "lucide-react";
import { shortSha } from "./ui-helpers.tsx";

const testEngineShortcuts = createShortcutRegistry({
  groups: ["Navigation", "General"],
});

type TestEngineNavItem = {
  readonly id: string;
  readonly to: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly shortcutKeys: string;
};

const TEST_ENGINE_NAV_GROUPS = [
  {
    label: "Overview",
    items: [
      {
        to: "/",
        label: "Overview",
        icon: HouseIcon,
        search: { window: 14 as const },
      },
      {
        to: "/workspaces",
        label: "Workspaces",
        icon: LayersIcon,
        search: { window: 14 as const },
      },
    ],
  },
  {
    label: "Reliability",
    items: [
      {
        to: "/flakes",
        label: "Flaky Tests",
        icon: AlertTriangleIcon,
        search: { window: 14 as const },
      },
      {
        to: "/slow",
        label: "Slowest Tests",
        icon: ClockIcon,
        search: { window: 14 as const },
      },
    ],
  },
  {
    label: "Quality",
    items: [
      {
        to: "/coverage",
        label: "Coverage",
        icon: PieChartIcon,
        search: { window: 14 as const, scope: "unit" as const },
      },
      {
        to: "/evals",
        label: "Evals",
        icon: FlaskConicalIcon,
        search: { window: 14 as const },
      },
      { to: "/runs", label: "Runs", icon: ActivityIcon, search: {} },
    ],
  },
] as const;

const TEST_ENGINE_NAV_ITEMS: readonly TestEngineNavItem[] = [
  {
    id: "overview",
    to: "/",
    label: "Overview",
    icon: HouseIcon,
    shortcutKeys: "g o",
  },
  {
    id: "workspaces",
    to: "/workspaces",
    label: "Workspaces",
    icon: LayersIcon,
    shortcutKeys: "g w",
  },
  {
    id: "flakes",
    to: "/flakes",
    label: "Flaky Tests",
    icon: AlertTriangleIcon,
    shortcutKeys: "g f",
  },
  {
    id: "slow",
    to: "/slow",
    label: "Slowest Tests",
    icon: ClockIcon,
    shortcutKeys: "g s",
  },
  {
    id: "coverage",
    to: "/coverage",
    label: "Coverage",
    icon: PieChartIcon,
    shortcutKeys: "g c",
  },
  {
    id: "evals",
    to: "/evals",
    label: "Evals",
    icon: FlaskConicalIcon,
    shortcutKeys: "g e",
  },
  {
    id: "runs",
    to: "/runs",
    label: "Runs",
    icon: ActivityIcon,
    shortcutKeys: "g r",
  },
];

/** Focuses the active page's primary search input when present; returns false otherwise. */
function focusTableSearch(
  root: ParentNode | undefined = typeof document === "undefined"
    ? undefined
    : document,
): boolean {
  if (root === undefined) return false;
  const input = root.querySelector<HTMLInputElement>(
    'main input[type="search"], input[type="search"]',
  );
  if (input === null) return false;
  input.focus();
  input.select();
  return true;
}

function registerTestEngineShortcuts(
  registry: ShortcutRegistry,
  handlers: {
    readonly navigate: (href: string) => void;
    readonly openShortcuts: () => void;
    readonly focusSearch?: () => boolean;
  },
): () => void {
  const focusSearch = handlers.focusSearch ?? (() => focusTableSearch());
  return registry.register([
    ...TEST_ENGINE_NAV_ITEMS.map((item) => ({
      id: `nav-${item.id}`,
      keys: item.shortcutKeys,
      description: `Go to ${item.label}`,
      group: "Navigation",
      run: () => {
        handlers.navigate(item.to);
      },
    })),
    {
      id: "focus-search",
      keys: "/",
      description: "Focus table search",
      group: "General",
      run: () => focusSearch(),
    },
    {
      id: "command-palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "General",
    },
    {
      id: "help",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.openShortcuts();
      },
    },
  ]);
}

type TestEnginePaletteData = {
  readonly workspaces: readonly string[];
  readonly runs: readonly RunSummaryRow[];
  readonly flakes: readonly FlakyTestRow[];
  readonly evals: readonly EvalSuiteSummary[];
  readonly onNavigate: (href: string) => void;
};

/**
 * Local `⌘K` sections for Test Engine: page navigation plus loaded workspaces,
 * recent runs, flaky tests, and eval suites from the TanStack Query cache.
 */
function buildTestEnginePaletteSections({
  workspaces,
  runs,
  flakes,
  evals,
  onNavigate,
}: TestEnginePaletteData): PaletteSections<undefined> {
  const sections: {
    readonly heading: string;
    readonly items: readonly PaletteCommand<undefined>[];
  }[] = [
    {
      heading: "Test Engine",
      items: TEST_ENGINE_NAV_ITEMS.map((item) => ({
        id: `test-engine:${item.id}`,
        label: item.label,
        detail: item.to,
        icon: item.icon,
        href: item.to,
        run: () => {
          onNavigate(item.to);
        },
      })),
    },
  ];

  if (workspaces.length > 0) {
    sections.push({
      heading: "Workspaces",
      items: workspaces.map((workspace) => {
        const href = `/flakes?window=14&workspace=${encodeURIComponent(workspace)}`;
        return {
          id: `test-engine:workspace:${workspace}`,
          label: workspace,
          detail: "Flaky tests",
          keywords: `${workspace} workspace flakes slow`,
          icon: LayersIcon,
          href,
          run: () => {
            onNavigate(href);
          },
        };
      }),
    });
  }

  if (runs.length > 0) {
    sections.push({
      heading: "Recent runs",
      items: runs.slice(0, 20).map((run) => {
        const href = `/runs/${encodeURIComponent(run.id)}`;
        return {
          id: `test-engine:run:${run.id}`,
          label: `#${String(run.pipelineNumber)} ${run.workflow}`,
          detail: `${run.branch} · ${run.status}`,
          keywords: `${String(run.pipelineNumber)} ${run.workflow} ${run.branch} ${shortSha(run.commitSha)} ${run.commitSha} ${run.testClass} ${run.trigger} ${run.status}`,
          icon: ActivityIcon,
          href,
          run: () => {
            onNavigate(href);
          },
        };
      }),
    });
  }

  if (flakes.length > 0) {
    sections.push({
      heading: "Flaky tests",
      items: flakes.slice(0, 20).map((flake) => {
        const href = `/flakes?window=14&workspace=${encodeURIComponent(flake.workspace)}`;
        return {
          id: `test-engine:flake:${flake.testCaseId}`,
          label: flake.caseName,
          detail: `${flake.workspace} · ${flake.suiteName}`,
          keywords: `${flake.caseName} ${flake.workspace} ${flake.suiteName} ${flake.runner} flaky`,
          icon: AlertTriangleIcon,
          href,
          run: () => {
            onNavigate(href);
          },
        };
      }),
    });
  }

  if (evals.length > 0) {
    sections.push({
      heading: "Eval suites",
      items: evals.map((suite) => {
        const href = "/evals?window=14";
        return {
          id: `test-engine:eval:${suite.suite}`,
          label: suite.suite,
          detail: `${suite.workspace} · ${suite.latestStatus}`,
          keywords: `${suite.suite} ${suite.workspace} ${suite.target ?? ""} ${suite.cadence} eval`,
          icon: FlaskConicalIcon,
          href,
          run: () => {
            onNavigate(href);
          },
        };
      }),
    });
  }

  return sections;
}

export const testEngineShell = {
  shortcuts: testEngineShortcuts,
  navGroups: TEST_ENGINE_NAV_GROUPS,
  registerShortcuts: registerTestEngineShortcuts,
  buildPaletteSections: buildTestEnginePaletteSections,
};
