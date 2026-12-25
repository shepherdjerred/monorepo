/** Which workspaces and test kinds `.coverage-baseline.json` must account for. */
import type { TestManifest } from "../../ci/test-manifest-schema.ts";
import {
  BASELINE_FILE,
  type CoverageBaseline,
  METRICS,
  recordCommand,
  UNMEASURED_KINDS,
} from "../../lib/lcov/baseline.ts";
import { coverageReportSteps } from "../../lib/lcov/measure.ts";

type RegistryInput = {
  readonly manifest: Pick<TestManifest, "workspaces" | "separateTests">;
  /** Repository-relative paths of every tracked file. */
  readonly files: readonly string[];
  readonly baseline: CoverageBaseline;
  /** The baseline at the merge base; undefined when it had none. */
  readonly base: CoverageBaseline | undefined;
};

const TEST_FILES = {
  python: /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/u,
  swift: /Tests\.swift$/u,
} as const;

function unmeasuredKinds({ manifest, files }: RegistryInput): Set<string> {
  const kinds = new Set<string>(
    manifest.workspaces.flatMap(({ steps }) =>
      steps.map(({ runner }) => runner),
    ),
  );
  for (const [kind, pattern] of Object.entries(TEST_FILES)) {
    if (
      files.some((file) => !file.startsWith("sandbox/") && pattern.test(file))
    )
      kinds.add(kind);
  }
  return kinds;
}

function kindViolations(input: RegistryInput): string[] {
  const present = unmeasuredKinds(input);
  return UNMEASURED_KINDS.flatMap((kind) => {
    const recorded = input.baseline.unmeasured[kind] !== undefined;
    if (present.has(kind) === recorded) return [];
    return recorded
      ? [
          `"unmeasured" lists ${kind}, but no ${kind} tests are left; remove it.`,
        ]
      : [
          `${kind} tests have no coverage collector and no reason; add "${kind}" to "unmeasured".`,
        ];
  });
}

/** One workspace with tests: exactly one of a figure and an exemption. */
function workspaceViolations(
  name: string,
  steps: TestManifest["workspaces"][number]["steps"],
  { workspaces, exemptions }: CoverageBaseline,
): string[] {
  const entry = workspaces[name];
  const exempt = exemptions[name] !== undefined;
  const reports = coverageReportSteps(steps);
  const measured = reports.length > 0;
  if (entry !== undefined && exempt) {
    return [
      `${name} is in both "workspaces" and "exemptions"; remove its ${measured ? "exemption" : "figures"}.`,
    ];
  }
  // The nightly fails an exemption whose reports do measure the workspace.
  if (measured && !exempt && entry === undefined) {
    return [
      `${name} has tests that measure coverage but no baseline. Record it with:\n    ${recordCommand(name)}`,
    ];
  }
  if (!measured && entry !== undefined) {
    return [
      `${name} has figures, but no ci tier step of it measures coverage; replace them with an exemption and its reason.`,
    ];
  }
  if (!exempt && !measured) {
    return [
      `${name} has tests, and none of them measures coverage; add "${name}": "<reason>" to "exemptions".`,
    ];
  }
  if (
    entry !== undefined &&
    (entry.functions !== undefined) !==
      reports.some(({ functions }) => functions)
  ) {
    return [
      entry.functions === undefined
        ? `${name} has no functions figure, but its reports count functions. Record it again with:\n    ${recordCommand(name)}`
        : `${name} has a functions figure, but its reports count none; remove "functions" and give a "reason".`,
    ];
  }
  return [];
}

/** A figure below the one at the merge base needs a reason written for it. */
function loweredViolations({ baseline, base }: RegistryInput): string[] {
  return Object.entries(baseline.workspaces).flatMap(([name, entry]) => {
    const before = base?.workspaces[name];
    if (before === undefined) return [];
    const lowered = METRICS.filter(
      (metric) => (entry[metric] ?? 0) < (before[metric] ?? 0),
    );
    const reasoned =
      entry.reason !== undefined && entry.reason !== before.reason;
    return reasoned || lowered.length === 0
      ? []
      : [
          `${name} lowers ${lowered
            .map(
              (metric) =>
                `${metric} ${String(before[metric])} -> ${String(entry[metric] ?? "none")}`,
            )
            .join(
              ", ",
            )} without a new "reason" in its entry; say why coverage fell, or restore the figure.`,
        ];
  });
}

/** Everything wrong with the baseline, one message each. */
export function registryViolations(input: RegistryInput): string[] {
  const { manifest, baseline } = input;
  const tested = [
    ...manifest.workspaces.map(({ package: name, steps }) => ({ name, steps })),
    ...manifest.separateTests.map(({ package: name }) => ({ name, steps: [] })),
  ];
  const names = new Set(tested.map(({ name }) => name));
  const gone = [
    ...new Set([
      ...Object.keys(baseline.workspaces),
      ...Object.keys(baseline.exemptions),
    ]),
  ].filter((name) => !names.has(name));
  return [
    ...tested.flatMap(({ name, steps }) =>
      workspaceViolations(name, steps, baseline),
    ),
    ...gone.map(
      (name) =>
        `${name} is listed, but no workspace of that name has tests; remove its entry.`,
    ),
    ...kindViolations(input),
    ...loweredViolations(input),
  ].map((violation) => `${BASELINE_FILE}: ${violation}`);
}
