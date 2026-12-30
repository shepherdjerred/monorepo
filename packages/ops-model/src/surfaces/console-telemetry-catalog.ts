import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

type ConsoleEntry = {
  readonly id: string;
  /** The console is worked out from this, never from the payload. */
  readonly origin: string;
  /** Route patterns, never paths: `/runs/$runId`. */
  readonly routes: readonly string[];
  readonly procedures: readonly string[];
};

/**
 * The consoles that may report, and the only names stored for each. Each
 * console has a test that compares its entry with its real router.
 */
export const CONSOLES = [
  {
    id: "test-engine",
    origin: APP_HOSTS.testEngine,
    routes: [
      "/",
      "/workspaces",
      "/flakes",
      "/slow",
      "/coverage",
      "/evals",
      "/runs",
      "/runs/$runId",
    ],
    procedures: [
      "overview.summary",
      "overview.executions",
      "overview.matrix",
      "overview.workspaces",
      "flakes.list",
      "tests.slowest",
      "coverage.trends",
      "coverage.byWorkspace",
      "coverage.comparison",
      "runs.list",
      "runs.detail",
      "evals.suites",
      "evals.runs",
      "evals.detail",
    ],
  },
] as const satisfies readonly ConsoleEntry[];
