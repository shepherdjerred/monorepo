import {
  dependencyClosure,
  loadWorkspaces,
  type WorkspacePackage,
} from "../selectors/select-image-targets-workspaces.ts";
import { globalPaths } from "../migration-core.ts";
import { deployScripts, sitePaths } from "../selectors/site-lane-paths.ts";

/**
 * `test:e2e` runs a Playwright project; `test:browser` runs Vitest browser-mode
 * suites. Both need the Playwright image's browsers, so they share this lane.
 */
export type PlaywrightTask = "test:e2e" | "test:browser";

export type PlaywrightTarget = {
  readonly package: string;
  readonly reportDirectory: string;
  /** Defaults to `test:e2e`. */
  readonly task?: PlaywrightTask;
  /** Explicit multi-task list when a package runs both Playwright and Vitest browser mode. */
  readonly tasks?: readonly PlaywrightTask[];
};

export function playwrightTask(target: PlaywrightTarget): PlaywrightTask {
  return target.tasks?.[0] ?? target.task ?? "test:e2e";
}

export function playwrightTasks(
  target: PlaywrightTarget,
): readonly PlaywrightTask[] {
  return target.tasks ?? [target.task ?? "test:e2e"];
}

export function playwrightReportFilename(task: PlaywrightTask): string {
  return task === "test:browser" ? "vitest-browser.xml" : "playwright.xml";
}

export const PLAYWRIGHT_TARGETS: readonly PlaywrightTarget[] = [
  {
    package: "@shepherdjerred/delivery",
    reportDirectory: "shepherdjerred__delivery",
    tasks: ["test:e2e", "test:browser"],
  },
  {
    package: "@shepherdjerred/tracker",
    reportDirectory: "shepherdjerred__tracker",
  },
  {
    package: "@shepherdjerred/tasknotes-web",
    reportDirectory: "shepherdjerred__tasknotes-web",
  },
  {
    package: "@shepherdjerred/artifacts",
    reportDirectory: "shepherdjerred__artifacts",
  },
  { package: "sjer.red", reportDirectory: "sjer.red" },
  {
    package: "@shepherdjerred/docs-wiki",
    reportDirectory: "shepherdjerred__docs-wiki",
  },
  {
    package: "@shepherdjerred/alert-dashboard",
    reportDirectory: "shepherdjerred__alert-dashboard",
    tasks: ["test:e2e", "test:browser"],
  },
  {
    package: "@shepherdjerred/media",
    reportDirectory: "shepherdjerred__media",
  },
  {
    package: "@shepherdjerred/orange",
    reportDirectory: "shepherdjerred__orange",
  },
  {
    package: "@scout-for-lol/app",
    reportDirectory: "scout-for-lol__app",
    task: "test:browser",
  },
  {
    package: "@scout-for-lol/design-system",
    reportDirectory: "scout-for-lol__design-system",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/console-ui",
    reportDirectory: "shepherdjerred__console-ui",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/test-engine",
    reportDirectory: "shepherdjerred__test-engine",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/console-client",
    reportDirectory: "shepherdjerred__console-client",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/flags",
    reportDirectory: "shepherdjerred__flags",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/golink",
    reportDirectory: "shepherdjerred__golink",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/mail",
    reportDirectory: "shepherdjerred__mail",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/charts",
    reportDirectory: "shepherdjerred__charts",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/ci-cache",
    reportDirectory: "shepherdjerred__ci-cache",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/storm-livemap",
    reportDirectory: "shepherdjerred__storm-livemap",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/streambot",
    reportDirectory: "shepherdjerred__streambot",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/errors",
    reportDirectory: "shepherdjerred__errors",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/console-audit",
    reportDirectory: "shepherdjerred__console-audit",
    task: "test:browser",
  },
  {
    package: "@shepherdjerred/browser",
    reportDirectory: "shepherdjerred__browser",
    task: "test:browser",
  },
  {
    // Storm promotion's client against the real browser service.
    package: "@shepherdjerred/temporal",
    reportDirectory: "shepherdjerred__temporal",
    task: "test:browser",
  },
] as const;

const ALL_TARGET_INPUTS = [
  // Site consumers use the same global inputs. A generator or handoff change
  // must select their tested artifact producers before deploy requests them.
  ...globalPaths,
  "ci/ci-playwright/",
  "packages/woodpecker-config-extension/src/pipeline/lanes/playwright.ts",
  "ci/scripts/bun-install.sh",
  "packages/ops-model/src/images/image-selection-lockfile.ts",
  "ci/scripts/selection/playwright-partition.ts",
  "ci/scripts/selection/playwright-install.ts",
  "ci/scripts/selection/playwright-comparison.ts",
  "ci/scripts/selection/playwright-gate-inputs.ts",
  "ci/scripts/selection/playwright-lock-inputs.ts",
  "ci/scripts/selection/playwright-baseline.ts",
  "ci/scripts/selectors/site-lane-paths.ts",
  "ci/scripts/selection/playwright-targets.ts",
  "ci/scripts/selection/run-playwright.ts",
  "ci/scripts/selectors/select-image-targets-workspaces.ts",
  "ci/scripts/toolchain.sh",
  ".mise.toml",
  "mise.lock",
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "scripts/ci-test-manifest.json",
  "patches/",
  "scripts/ci/ci-reporting.ts",
  "scripts/ci/verify/page-dates.ts",
  "scripts/ci/verify/toolchain.ts",
  "scripts/ci/test-manifest-schema.ts",
  "scripts/ci/namespace-playwright-reports.ts",
  "scripts/ci/write-ci-report-index.ts",
  "scripts/lib/json.ts",
  "turbo.json",
] as const;

const SCOUT_TARGET_INPUTS = [
  "packages/scout-for-lol/oxlint.config.ts",
  "packages/scout-for-lol/package.json",
  "packages/scout-for-lol/scripts/dev/dev-web.ts",
  "packages/scout-for-lol/tsconfig.base.json",
] as const;

const SITE_ARTIFACT_INPUTS = [
  "config/analytics-sites.json",
  ...deployScripts,
] as const;
const SJER_RED_INPUTS = [
  ...sitePaths["site-sjer-red"],
  "scripts/checks/check-built-internal-links.ts",
] as const;

const SCOUT_TARGETS = new Set([
  "@scout-for-lol/app",
  "@scout-for-lol/design-system",
]);
export const SITE_ARTIFACT_TARGETS = new Set([
  "sjer.red",
  "@shepherdjerred/docs-wiki",
]);

// Browser acceptance can start a service that the shipped client does not
// import directly. The console audit serves every console's built client
// from its own server.
const SYNTHETIC_WORKSPACE_DEPENDENCIES: Readonly<
  Record<string, readonly string[]>
> = {
  "@shepherdjerred/tasknotes-web": ["tasknotes-server"],
  "@shepherdjerred/console-audit": [
    "@shepherdjerred/alert-dashboard",
    "@shepherdjerred/charts",
    "@shepherdjerred/ci-cache",
    "@shepherdjerred/delivery",
    "@shepherdjerred/errors",
    "@shepherdjerred/feeds",
    "@shepherdjerred/flags",
    "@shepherdjerred/golink",
    "@shepherdjerred/mail",
    "@shepherdjerred/tracker",
    "@shepherdjerred/artifacts",
    "@shepherdjerred/experiments",
    "@shepherdjerred/test-engine",
    "@shepherdjerred/analytics",
  ],
};

export type PlaywrightSelection = {
  readonly mode: "selected" | "all";
  readonly globalReason: string | null;
  readonly targets: readonly PlaywrightTarget[];
  readonly reasons: Readonly<Record<string, readonly string[]>>;
};

function matches(path: string, input: string): boolean {
  return (
    path === input || path.startsWith(input.endsWith("/") ? input : `${input}/`)
  );
}

function matchingInput(
  path: string,
  inputs: readonly string[],
): string | undefined {
  return inputs.find((input) => matches(path, input));
}

export function allPlaywrightTargets(reason: string): PlaywrightSelection {
  return {
    mode: "all",
    globalReason: reason,
    targets: PLAYWRIGHT_TARGETS,
    reasons: Object.fromEntries(
      PLAYWRIGHT_TARGETS.map((target) => [target.package, [reason]]),
    ),
  };
}

function addReason(
  reasons: Map<string, string[]>,
  target: string,
  reason: string,
): void {
  const current = reasons.get(target);
  if (current === undefined) {
    reasons.set(target, [reason]);
  } else if (!current.includes(reason)) {
    current.push(reason);
  }
}

function addWorkspaceClosureReasons(
  target: PlaywrightTarget,
  changedPaths: readonly string[],
  packages: ReadonlyMap<string, WorkspacePackage>,
  reasons: Map<string, string[]>,
): void {
  const closure = dependencyClosure(target.package, packages);
  for (const dependency of SYNTHETIC_WORKSPACE_DEPENDENCIES[target.package] ??
    []) {
    // A started service brings its own workspace dependencies.
    for (const name of dependencyClosure(dependency, packages)) {
      closure.add(name);
    }
  }
  for (const dependency of closure) {
    const workspace = packages.get(dependency);
    if (workspace === undefined) {
      throw new Error(
        `workspace disappeared while selecting ${target.package}`,
      );
    }
    for (const changedPath of changedPaths) {
      if (!changedPath.startsWith(workspace.dir)) continue;
      addReason(
        reasons,
        target.package,
        `workspace closure: ${changedPath} under ${workspace.dir}`,
      );
    }
  }
}

export function additionalPlaywrightInstallFilters(
  selectedPackages: readonly string[],
): readonly string[] {
  return [
    ...new Set(
      selectedPackages.flatMap(
        (packageName) => SYNTHETIC_WORKSPACE_DEPENDENCIES[packageName] ?? [],
      ),
    ),
  ];
}

function addConfiguredInputReasons(options: {
  readonly target: PlaywrightTarget;
  readonly changedPaths: readonly string[];
  readonly targetPackages: ReadonlySet<string>;
  readonly inputs: readonly string[];
  readonly label: string;
  readonly reasons: Map<string, string[]>;
}): void {
  if (!options.targetPackages.has(options.target.package)) return;
  for (const changedPath of options.changedPaths) {
    const input = matchingInput(changedPath, options.inputs);
    if (input === undefined) continue;
    addReason(
      options.reasons,
      options.target.package,
      `${options.label}: ${changedPath} (matches ${input})`,
    );
  }
}

export async function selectPlaywrightTargets(
  changedPaths: readonly string[],
  repoRoot = process.cwd(),
  workspacePackages?: ReadonlyMap<string, WorkspacePackage>,
  scoutInstall?: string,
): Promise<PlaywrightSelection> {
  for (const path of changedPaths) {
    const input = matchingInput(path, ALL_TARGET_INPUTS);
    if (input !== undefined) {
      return allPlaywrightTargets(
        `global browser input changed: ${path} (matches ${input})`,
      );
    }
  }

  const packages = workspacePackages ?? (await loadWorkspaces(repoRoot));
  const reasons = new Map<string, string[]>();
  for (const target of PLAYWRIGHT_TARGETS) {
    addWorkspaceClosureReasons(target, changedPaths, packages, reasons);
    if (
      changedPaths.includes("scripts/lib/e2e/e2e-port.ts") &&
      playwrightTasks(target).includes("test:e2e")
    ) {
      addReason(reasons, target.package, "shared Playwright port resolver");
    }
    if (scoutInstall !== undefined && SCOUT_TARGETS.has(target.package)) {
      addReason(
        reasons,
        target.package,
        `Scout install dependency: ${scoutInstall}`,
      );
    }
    const context = { target, changedPaths, reasons };
    addConfiguredInputReasons({
      ...context,
      targetPackages: SCOUT_TARGETS,
      inputs: SCOUT_TARGET_INPUTS,
      label: "shared Scout input",
    });
    addConfiguredInputReasons({
      ...context,
      targetPackages: SITE_ARTIFACT_TARGETS,
      inputs: SITE_ARTIFACT_INPUTS,
      label: "site artifact input",
    });
    addConfiguredInputReasons({
      ...context,
      targetPackages: new Set(["sjer.red"]),
      inputs: SJER_RED_INPUTS,
      label: "sjer.red build input",
    });
  }

  const targets = PLAYWRIGHT_TARGETS.filter((target) =>
    reasons.has(target.package),
  );
  return {
    mode: "selected",
    globalReason: null,
    targets,
    reasons: Object.fromEntries(reasons),
  };
}
