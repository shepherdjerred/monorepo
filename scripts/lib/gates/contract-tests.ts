import {
  CDK,
  CLUSTER_BASELINE,
  MONITORING,
  affectsChartInventory,
} from "./chart-inventories.ts";
import path from "node:path";
import { COPY_TEST, RENDERED_INPUTS, RESOURCE_CHARTS } from "./definitions.ts";
import { z } from "zod";
import releaseConfig from "../../../release-please-config.json";

const PLAYWRIGHT_PINS = "ci/scripts/images/update-ci-image-pin.test.ts";
const CI_REPORTING = "scripts/ci/ci-reporting.test.ts";
const IMAGE_INPUTS = "ci/scripts/images/application-image-inputs.test.ts";
const SMOKE_COMMANDS = "ci/scripts/images/smoke-app-in-image.ts";

// Only changes to selector policy or Dockerfile inputs need the live contracts.
// In particular, changing a dependency in bun.lock does not select these tests.
export function affectsImageSelectors(file: string): boolean {
  return (
    /(?:^|[/.])Dockerfile$/u.test(file) ||
    (file.startsWith("ci/scripts/selectors/select-image-targets") &&
      file.endsWith(".ts")) ||
    file === "ci/scripts/images/bake/config.ts" ||
    file === "ci/scripts/images/image-targets.ts" ||
    file === "packages/ops-model/src/image-targets.json" ||
    file === "packages/ops-model/src/images/image-targets.ts" ||
    file === "packages/ops-model/src/images/image-selection-lockfile.ts"
  );
}

// The repository-relative file is the task id on both the branch and main.
export const SELECTOR_TESTS: ReadonlySet<string> = new Set([
  "ci/scripts/selectors/select-image-targets.test.ts",
  "ci/scripts/selectors/select-image-targets-dockerfiles.test.ts",
]);

const FLAGS = "packages/feature-flags";
const DEPLOYMENTS = `${FLAGS}/src/deployments.ts`;
const STORM_STATS = "packages/storm-stats";
const DOTFILES = "packages/dotfiles";
const SPACES = `${DOTFILES}/private_dot_config/herdr-app/mods/my-spaces`;

// The Storm Stats and Dotfiles test scripts already name a directory. Calling
// Vitest directly keeps that directory out of the file filter.
function vitestArgs(config: string): string[] {
  return ["--no-install", "--bun", "vitest", "--config", config, "run"];
}
const PACKAGE_VITEST = vitestArgs("../../vitest.config.ts");

// These three tests read both the source catalog and Renovate's pin rules.
const PIN_CONFIG = "scripts/renovate-config.test.ts";
const PIN_TESTS = new Set([
  "scripts/renovate-mirrored-pins.test.ts",
  PIN_CONFIG,
  "scripts/renovate-catalog-special.test.ts",
]);

export const TOOLCHAIN_TEST = "scripts/ci/verify/toolchain.test.ts";
const SCOUT_BACKEND = "packages/scout-for-lol/packages/backend";
const OPS_MODEL = "packages/ops-model";
const CATALOG_DOCUMENT = `${OPS_MODEL}/catalog-document.json`;
const SERVICES = `${OPS_MODEL}/services.json`;
// An image that gains an owner can no longer be exempt from registration.
const IMAGE_OWNERSHIP_INPUTS = [
  SERVICES,
  "packages/version-catalog/src/image-registry.json",
  "scripts/checks/service-registration-exemptions.json",
];
export const CHART_TESTS: ReadonlySet<string> = new Set([
  CLUSTER_BASELINE,
  `${CDK}/src/catalog/catalog-inventory.test.ts`,
]);
const HA_RULES = `${MONITORING}monitoring/rules/homeassistant`;
const PLATFORM_TEST = `${CDK}/src/platform-model/rendered-on-both-sides.test.ts`;
const TOFU_STACK = /^packages\/homelab\/src\/tofu\/[^/]+\/main\.tf\.json$/u;
const ACTIVATION_TESTS = [
  PLATFORM_TEST,
  `${CDK}/src/fleet-policy/fleet-policy.test.ts`,
  `${CDK}/src/backup-policy/pvc-backup-policy.test.ts`,
];

type Group = {
  tests: ReadonlySet<string>;
  affected: (file: string, workspaces: ReadonlySet<string>) => boolean;
};

type Suite = {
  cwd: string;
  groups: readonly Group[];
  args: readonly string[];
};

function fileContract(test: string, ...inputs: string[]): Group {
  const watched = new Set([test, ...inputs]);
  return { tests: new Set([test]), affected: (file) => watched.has(file) };
}

const TEMPORAL = "packages/temporal";
const SCHEDULES = `${TEMPORAL}/src/schedules`;
const HUB = "packages/alert-dashboard";

function vitestSuite(cwd: string, ...groups: Group[]): Suite {
  return { cwd, groups, args: PACKAGE_VITEST };
}

function packageContract(
  cwd: string,
  test: string,
  affects: (file: string) => boolean,
): Suite {
  return vitestSuite(cwd, {
    tests: new Set([test]),
    // Source-only trains can omit the workspace inventory.
    affected: (file, workspaces) =>
      (workspaces.size === 0 || workspaces.has(cwd)) &&
      (file === test || affects(file)),
  });
}

// Match the roots and exclusions of console-ui's conformanceProblems scan.
const HUB_ROOTS = ["client", "modules", "styles"].map(
  (dir) => `${HUB}/src/${dir}/`,
);
const HUB_SKIPPED =
  /\/(?:node_modules|dist|generated|e2e|fixtures|test-fixtures)\//u;
function affectsHubConformance(file: string): boolean {
  return (
    file === `${HUB}/index.html` ||
    file === `${HUB}/src/client/conformance-allowlist.json` ||
    (HUB_ROOTS.some((root) => file.startsWith(root)) &&
      /\.(?:css|tsx?)$/u.test(file) &&
      !/\.(?:test|spec)\.tsx?$/u.test(file) &&
      !file.endsWith(".d.ts") &&
      !HUB_SKIPPED.test(file))
  );
}

const SUITES: readonly Suite[] = [
  {
    cwd: "scripts",
    groups: [
      { tests: SELECTOR_TESTS, affected: affectsImageSelectors },
      fileContract(
        "scripts/checks/check-ai-architecture.test.ts",
        "scripts/checks/check-ai-architecture.ts",
        "scripts/checks/ai/provider-credential-wiring.ts",
        "scripts/checks/ai/provider-endpoint-paths.ts",
      ),
      fileContract(
        "scripts/lib/gates/release-metadata.test.ts",
        "scripts/lib/npm-release-eligibility.ts",
        "release-please-config.json",
        ...Object.keys(releaseConfig.packages).map(
          (dir) => `${dir}/package.json`,
        ),
      ),
      {
        tests: new Set([CI_REPORTING]),
        affected: (file) =>
          file === CI_REPORTING ||
          file === `${CDK}/turbo.json` ||
          (file.startsWith("packages/") && file.endsWith("/ci-tests.json")),
      },
      fileContract(
        TOOLCHAIN_TEST,
        "package.json",
        "turbo.json",
        ".mise.toml",
        "mise.lock",
        "scripts/ci/verify/page-dates.ts",
        "scripts/ci/verify/toolchain.ts",
      ),
      // A valid smoke command can still be invisible to the catalog reader.
      fileContract(
        "scripts/checks/service-registration.test.ts",
        SMOKE_COMMANDS,
        "scripts/checks/service-registration/inputs.ts",
      ),
      {
        tests: new Set([PLAYWRIGHT_PINS]),
        affected: (file, workspaces) =>
          file === PLAYWRIGHT_PINS ||
          file === "ci/scripts/images/update-ci-image-pin-core.ts" ||
          file === "ci/ci-playwright/PACKAGE_VERSION" ||
          file === "package.json" ||
          (file.endsWith("/package.json") &&
            workspaces.has(path.posix.dirname(file))),
      },
      // Only the configuration test extracts version hints from Dockerfiles.
      // Register each file once even if a pin rule and its image change together.
      ...Array.from(PIN_TESTS, (test): Group => ({
        tests: new Set([test]),
        affected: (file) =>
          file === "packages/version-catalog/src/catalog.json" ||
          file === "renovate.json" ||
          PIN_TESTS.has(file) ||
          (test === PIN_CONFIG &&
            (file.startsWith("ci/ci-") || file.startsWith("packages/")) &&
            file.endsWith("/Dockerfile")),
      })),
      fileContract(...COPY_TEST),
      {
        tests: new Set([IMAGE_INPUTS]),
        affected: (file) =>
          file === IMAGE_INPUTS ||
          file === SMOKE_COMMANDS ||
          file === "ci/scripts/images/bake/config.ts" ||
          file === "ci/application-image-smoke.Dockerfile" ||
          (file.startsWith("packages/") && file.endsWith("/Dockerfile")),
      },
    ],
    args: vitestArgs("../vitest.config.ts"),
  },
  {
    cwd: FLAGS,
    groups: [
      fileContract(`${FLAGS}/src/deployments.test.ts`, DEPLOYMENTS),
      fileContract(
        `${FLAGS}/src/managed-flag-inventory.test.ts`,
        `${FLAGS}/src/managed-flag-inventory.json`,
        `${FLAGS}/src/managed-flag-inventory.ts`,
        `${FLAGS}/src/retired-flag-declarations.ts`,
        `${FLAGS}/src/managed-flag-keys.generated.ts`,
        `${FLAGS}/scripts/generate-flag-types.ts`,
      ),
    ],
    args: ["run", "test"],
  },
  vitestSuite(
    STORM_STATS,
    fileContract(
      `${STORM_STATS}/src/server/new-player-journey.test.ts`,
      `${STORM_STATS}/src/server/schema.ts`,
      `${STORM_STATS}/src/server/ingest/batch.ts`,
      `${STORM_STATS}/src/server/connection/reports.ts`,
    ),
  ),
  vitestSuite(
    DOTFILES,
    fileContract(
      `${DOTFILES}/scripts/herdr-exhausted.test.ts`,
      `${SPACES}/git.js`,
      `${SPACES}/main.js`,
    ),
  ),
  {
    cwd: CDK,
    groups: [
      ...Array.from(CHART_TESTS, (test): Group => ({
        tests: new Set([test]),
        affected: (file) =>
          CHART_TESTS.has(file) ||
          file === CATALOG_DOCUMENT ||
          file === SERVICES ||
          affectsChartInventory(test, file),
      })),
      fileContract(
        `${CDK}/src/testing/first-party-snapshots.test.ts`,
        ...RENDERED_INPUTS.map((file) => `${CDK}/src/${file}`),
      ),
      {
        tests: new Set([`${HA_RULES}.test.ts`]),
        affected: (file) =>
          file === `${HA_RULES}.test.ts` ||
          file === `${HA_RULES}.ts` ||
          file === `${CDK}/config/homeassistant/configuration.yaml` ||
          (/^packages\/temporal\/src\/workflows\/ha\/[^/]+\.ts$/u.test(file) &&
            !file.endsWith(".test.ts")),
      },
      ...ACTIVATION_TESTS.map((test): Group => ({
        tests: new Set([test]),
        // The activator writes an ordinary environment for every service kind.
        affected: (file) =>
          ACTIVATION_TESTS.includes(file) ||
          (test === PLATFORM_TEST && TOFU_STACK.test(file)) ||
          /^packages\/delivery\/registrations\/ordinary\/[^/]+\/environment\.json$/u.test(
            file,
          ),
      })),
      fileContract(
        `${CDK}/src/resources/flags/feature-flag-environments.test.ts`,
        DEPLOYMENTS,
      ),
      ...RESOURCE_CHARTS.map((chart) =>
        fileContract(
          `${CDK}/src/cdk8s-charts/${chart}.test.ts`,
          `${CDK}/src/resources/${chart.replace(/\/index$/u, "")}/index.ts`,
        ),
      ),
      fileContract(
        `${CDK}/src/resources/delivery/ordinary-registrations.test.ts`,
        `${CDK}/src/resources/delivery/workflow-worker.ts`,
        `${CDK}/src/cdk8s-charts/platform/delivery-control-plane.ts`,
      ),
    ],
    // Use the package runner's hook timeout for the chart synthesis.
    args: ["run", "test"],
  },
  {
    cwd: OPS_MODEL,
    groups: [
      fileContract(
        `${OPS_MODEL}/src/catalog.test.ts`,
        ...IMAGE_OWNERSHIP_INPUTS,
      ),
      fileContract(
        `${OPS_MODEL}/src/delivery-catalog/ops-view.test.ts`,
        ...IMAGE_OWNERSHIP_INPUTS,
        CATALOG_DOCUMENT,
      ),
    ],
    args: ["run", "test"],
  },
  {
    cwd: SCOUT_BACKEND,
    groups: [
      fileContract(
        `${SCOUT_BACKEND}/scripts/ci-test-groups.test.ts`,
        `${SCOUT_BACKEND}/ci-tests.json`,
        `${SCOUT_BACKEND}/turbo.json`,
        `${SCOUT_BACKEND}/package.json`,
      ),
    ],
    args: ["run", "test"],
  },
  packageContract(
    TEMPORAL,
    `${SCHEDULES}/timeouts/schedule-timeouts.test.ts`,
    (file) =>
      file.startsWith(`${SCHEDULES}/`) &&
      file.endsWith(".ts") &&
      !/\.(?:test|spec|d)\.ts$/u.test(file),
  ),
  packageContract(
    HUB,
    `${HUB}/src/client/conformance.test.ts`,
    affectsHubConformance,
  ),
];

const GROUPS = SUITES.flatMap(({ groups }) => groups);
export const CONTRACT_TESTS: ReadonlySet<string> = new Set(
  GROUPS.flatMap(({ tests }) => [...tests]),
);

export function contractTestsFor(
  files: readonly string[],
  workspaces: ReadonlySet<string> = new Set(),
): string[] {
  return GROUPS.flatMap(({ tests, affected }) =>
    files.some((file) => affected(file, workspaces)) ? [...tests] : [],
  );
}

function command(suite: Suite, files: readonly string[]): string[] {
  return [
    ...suite.args,
    // Vitest also matches the nested helper test by basename, even with an
    // absolute filter. Keep this file-level probe exact on both checkouts.
    ...(files.includes(PIN_CONFIG)
      ? ["--exclude=checks/deps/renovate-config.test.ts"]
      : []),
    ...files.map((file) => path.posix.relative(suite.cwd, file)),
  ];
}

export function contractFix(taskId: string): string | undefined {
  const suite = SUITES.find(({ groups }) =>
    groups.some(({ tests }) => tests.has(taskId)),
  );
  if (suite === undefined) return;
  return `cd ${suite.cwd} && bun ${command(suite, [taskId]).join(" ")}`;
}

/** Preserve one command per affected workspace and one verdict per file. */
export function* contractRuns(tasks: readonly string[]) {
  for (const suite of SUITES) {
    const files = suite.groups.flatMap(({ tests }) =>
      [...tests].filter((file) => tasks.includes(file)),
    );
    if (files.length > 0)
      yield { cwd: suite.cwd, files, args: command(suite, files) };
  }
}

const TestResult = z.object({
  name: z.string(),
  status: z.enum(["passed", "failed"]),
});
const Report = z.object({ testResults: z.array(TestResult) });

export function contractFailures(
  root: string,
  files: readonly string[],
  report: unknown,
  exitCode: number,
): string[] {
  const { testResults } = Report.parse(report);
  const pending = new Map(files.map((file) => [path.join(root, file), file]));
  const failed: string[] = [];
  for (const { name, status } of testResults) {
    const key = path.normalize(name);
    const file = pending.get(key);
    if (file === undefined)
      throw new Error(`Unexpected Vitest result for ${name}`);
    pending.delete(key);
    if (status === "failed") failed.push(file);
  }
  if (pending.size > 0 || (exitCode === 0) !== (failed.length === 0))
    throw new Error(
      "Vitest did not report a matching result for every contract test",
    );
  return failed;
}
