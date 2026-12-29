import { readdir } from "node:fs/promises";
import path from "node:path";
import { cruise } from "dependency-cruiser";
import { withAstroWorkspace } from "#src/astro-workspace.ts";
import {
  DEFAULT_FIXTURE_ROOT,
  resolveArchitecture,
  sourceRootsOf,
} from "#src/definition.ts";
import {
  meaninglessLayers,
  measureLayerGaps,
  missingExactFiles,
} from "#src/layer-coverage.ts";
import {
  compareLayerGaps,
  readLayerGaps,
  shrinkLayerGaps,
} from "#src/layer-gaps.ts";
import {
  parseCruiseReport,
  renderViolations,
  restoreCruiseReportPaths,
} from "#src/cruise-result.ts";
import {
  baseOptions,
  requireDirectory,
  requireModules,
  requireSourceRoots,
} from "#src/options.ts";
import {
  expectedFixtureRuleNames,
  fixtureRules,
  sourceRules,
  typeExemptRuleNames,
} from "#src/rules.ts";
import { withoutTypeImports } from "#src/type-imports.ts";

export type ArchitectureCheckResult = {
  /** Modules dependency-cruiser actually looked at. Zero means the check was vacuous. */
  modulesCruised: number;
  /** Number of `severity: "error"` violations and layer-coverage errors. */
  errorCount: number;
  /** Human-readable report, empty when the cruise was clean. */
  report: string;
};

/**
 * Enforce a package's architecture against its real source tree.
 *
 * Throws — rather than passing — when a source root is missing or the cruise
 * found no modules in it. A rule set that silently inspects nothing is worse
 * than no rule set at all, because it reads as a green check, and with several
 * roots the others would hide the empty one.
 *
 * With `shrinkGaps`, recorded layer gaps that are closed are dropped first.
 */
export async function checkArchitecture(options: {
  packageRoot: string;
  definition: unknown;
  shrinkGaps?: boolean;
}): Promise<ArchitectureCheckResult> {
  const architecture = resolveArchitecture(options.definition);
  const roots = sourceRootsOf(architecture);
  await requireSourceRoots(options.packageRoot, roots);

  const rules = sourceRules(architecture);
  const report = await withAstroWorkspace(
    {
      packageRoot: options.packageRoot,
      roots,
      tsConfigFileName: architecture.tsConfigFileName,
    },
    async ({ baseDir, restorePath }) => {
      const cruised = await cruise([...roots], {
        ...baseOptions(baseDir, architecture, roots),
        ruleSet: { forbidden: rules },
      });
      return restoreCruiseReportPaths(
        parseCruiseReport(cruised.output),
        restorePath,
      );
    },
  );
  const modules = report.modules.map(({ source }) => source);
  requireModules(options.packageRoot, roots, modules);
  const summary = await withoutTypeImports(
    options.packageRoot,
    report,
    typeExemptRuleNames(architecture),
  );

  const gaps = measureLayerGaps(architecture, modules);
  if (options.shrinkGaps === true) {
    await shrinkLayerGaps(options.packageRoot, gaps);
  }
  const coverage = compareLayerGaps(
    gaps,
    await readLayerGaps(options.packageRoot),
  );
  const layerErrors = [
    ...(await meaninglessLayers(options.packageRoot, architecture, modules)),
    ...missingExactFiles(architecture, modules),
    ...coverage.errors,
  ];

  return {
    modulesCruised: report.summary.totalCruised,
    errorCount: summary.error + layerErrors.length,
    report: [
      renderViolations(summary.violations, rules),
      ...layerErrors.map((error) => `  error layer-coverage: ${error}`),
      coverage.advice === "" ? "" : `\n${coverage.advice}`,
    ]
      .filter((part) => part !== "")
      .join("\n"),
  };
}

export type FixtureCruiseResult = {
  /** Fixture files that were cruised, relative to the fixture root. */
  fixtureFiles: string[];
  /** Number of `severity: "error"` violations the fixtures provoked. */
  errorCount: number;
  /** Unique, sorted names of the fixture rules that fired. */
  violatedRuleNames: string[];
};

/**
 * Run the *derived* fixture rules against the committed negative fixtures.
 *
 * This is the non-vacuity proof: it demonstrates that each boundary and owner
 * rule can actually fail. Because the rules are derived from the same lists the
 * real check uses, a fixture cannot drift out of sync with the rule it proves.
 */
export async function cruiseArchitectureFixtures(options: {
  packageRoot: string;
  definition: unknown;
  fixtureRoot?: string;
}): Promise<FixtureCruiseResult> {
  const architecture = resolveArchitecture(options.definition);
  const fixtureRoot = options.fixtureRoot ?? DEFAULT_FIXTURE_ROOT;
  const fixtureDirectory = path.join(options.packageRoot, fixtureRoot);
  await requireDirectory(fixtureDirectory, "fixture root");
  if (expectedFixtureRuleNames(architecture).length === 0) {
    throw new Error(
      "cruiseArchitectureFixtures was called for a package that declares no layer boundaries or owners",
    );
  }

  const entries = await readdir(fixtureDirectory);
  const fixtureFiles = entries
    .filter(
      (entry) =>
        entry.endsWith(".ts") ||
        entry.endsWith(".tsx") ||
        entry.endsWith(".astro"),
    )
    .sort();
  if (fixtureFiles.length === 0) {
    throw new Error(`no negative fixtures found in ${fixtureDirectory}`);
  }

  const allRoots = [...sourceRootsOf(architecture), fixtureRoot];
  const stagedFixtureFiles = fixtureFiles.map((file) =>
    file.endsWith(".astro") ? `${file}.ts` : file,
  );
  const rules = fixtureRules(architecture, fixtureRoot, stagedFixtureFiles);
  const report = await withAstroWorkspace(
    {
      packageRoot: options.packageRoot,
      roots: allRoots,
      tsConfigFileName: architecture.tsConfigFileName,
    },
    async ({ baseDir, restorePath }) => {
      const cruised = await cruise(
        stagedFixtureFiles.map((file) => `${fixtureRoot}/${file}`),
        {
          ...baseOptions(baseDir, architecture, allRoots),
          ruleSet: { forbidden: rules },
        },
      );
      return restoreCruiseReportPaths(
        parseCruiseReport(cruised.output),
        restorePath,
      );
    },
  );
  const summary = await withoutTypeImports(
    options.packageRoot,
    report,
    typeExemptRuleNames(architecture),
  );
  const violatedRuleNames = [
    ...new Set(summary.violations.map((violation) => violation.rule.name)),
  ].sort();
  return {
    fixtureFiles,
    errorCount: summary.error,
    violatedRuleNames,
  };
}

/**
 * Assert the complete negative-fixture contract for a package's declared
 * layer boundaries and owners. Package tests call this shared assertion so the
 * contract is maintained in one place rather than copied into every adopter.
 */
export async function assertArchitectureFixtures(options: {
  packageRoot: string;
  definition: unknown;
  fixtureRoot?: string;
}): Promise<void> {
  const result = await cruiseArchitectureFixtures(options);
  const expectedRuleNames = expectedFixtureRuleNames(
    resolveArchitecture(options.definition),
  );

  if (result.violatedRuleNames.join("\n") !== expectedRuleNames.join("\n")) {
    throw new Error(
      `negative fixtures violated ${result.violatedRuleNames.join(", ")}, expected ${expectedRuleNames.join(", ")}`,
    );
  }
  if (result.errorCount !== result.fixtureFiles.length) {
    throw new Error(
      `negative fixtures produced ${String(result.errorCount)} errors for ${String(result.fixtureFiles.length)} fixture files`,
    );
  }
}
