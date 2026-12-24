import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { cruise, type ICruiseOptions } from "dependency-cruiser";
import {
  DEFAULT_FIXTURE_ROOT,
  type ResolvedArchitecture,
  resolveArchitecture,
  sourceRootsOf,
} from "#src/definition.ts";
import { parseCruiseReport, renderViolations } from "#src/cruise-result.ts";
import {
  expectedFixtureRuleNames,
  fixtureFilePrefix,
  fixtureRules,
  ownerFixturePrefix,
  sourceRules,
} from "#src/rules.ts";

/**
 * Boundaries apply to every edge kind, including `import type`.
 *
 * That is not a stylistic choice, it is the only honest option here.
 * dependency-cruiser only tags an edge `type-only` from its TypeScript
 * extractor, which it enables by resolving `typescript` in the range
 * `>=2.0.0 <7.0.0` through a `createRequire` anchored in its own directory.
 * Under Bun's isolated linker that lands on the flat fallback at
 * `node_modules/.bun/node_modules/typescript`, and this repository declares
 * `@typescript/native: npm:typescript@7.0.2` in a dozen or more packages — so
 * the version that wins is out of range, the extractor is silently skipped,
 * and every `import type` arrives as a plain `["local", "import"]`.
 *
 * Which version wins that flat fallback is not something a rule set should
 * depend on: it differs between a long-lived worktree and a fresh CI install,
 * so a `dependencyTypesNot: ["type-only"]` exemption would pass locally and do
 * nothing in CI. Rather than encode a knob that lies, boundaries hold for all
 * edge kinds, and a type shared across a boundary belongs in a shared module.
 *
 * `tsPreCompilationDeps: true` pins the same answer when the extractor *does*
 * load: without it a local run (TypeScript 6 on the flat fallback) drops
 * `import type` edges while CI (TypeScript 7 skipped) keeps them, so a cycle
 * closed by a type import passed locally and failed only in CI.
 *
 * `exportsFields`/`conditionNames` are what let enhanced-resolve follow the
 * `#subpath/*` imports several packages here declare.
 */
function baseOptions(
  packageRoot: string,
  architecture: ResolvedArchitecture,
  roots: readonly string[],
) {
  return {
    validate: true,
    tsPreCompilationDeps: true,
    baseDir: packageRoot,
    outputType: "json",
    doNotFollow: { path: "node_modules" },
    // A Python virtualenv is gitignored third-party code, like node_modules,
    // and a concurrent `uv run` may rewrite it during the walk.
    exclude: { path: String.raw`(?:^|/)\.venv(?:/|$)` },
    // Scope every rule to the package's own tree. With the isolated linker a
    // `workspace:*` dependency resolves through a symlink to a sibling source
    // directory, so without this a package inherits — and is failed by — its
    // dependencies' cycles, which their own checks already own.
    includeOnly: { path: `^(${roots.join("|")})/` },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
    },
    tsConfig: {
      fileName: path.join(packageRoot, architecture.tsConfigFileName),
    },
  } satisfies ICruiseOptions;
}

/**
 * Existence check with a message that names what was missing. `stat` failing is
 * the fail-fast signal; the wrapper only adds which kind of root it was.
 */
async function requireDirectory(
  directory: string,
  label: string,
): Promise<void> {
  const info = await stat(directory).catch((error: unknown) => {
    throw new Error(`${label} does not exist: ${directory}`, { cause: error });
  });
  if (!info.isDirectory()) {
    throw new Error(`${label} is not a directory: ${directory}`);
  }
}

export type ArchitectureCheckResult = {
  /** Modules dependency-cruiser actually looked at. Zero means the check was vacuous. */
  modulesCruised: number;
  /** Number of `severity: "error"` violations. */
  errorCount: number;
  /** Human-readable report, empty when the cruise was clean. */
  report: string;
};

/** A file whose imports are analysed, unlike JSON reached through an import. */
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/u;

/**
 * Enforce a package's architecture against its real source tree.
 *
 * Throws — rather than passing — when a source root is missing or the cruise
 * found no modules in it. A rule set that silently inspects nothing is worse
 * than no rule set at all, because it reads as a green check, and with several
 * roots the others would hide the empty one.
 */
export async function checkArchitecture(options: {
  packageRoot: string;
  definition: unknown;
}): Promise<ArchitectureCheckResult> {
  const architecture = resolveArchitecture(options.definition);
  const roots = sourceRootsOf(architecture);
  for (const root of roots) {
    await requireDirectory(path.join(options.packageRoot, root), "source root");
  }

  const rules = sourceRules(architecture);
  const cruised = await cruise([...roots], {
    ...baseOptions(options.packageRoot, architecture, roots),
    ruleSet: { forbidden: rules },
  });
  const report = parseCruiseReport(cruised.output);
  for (const root of roots) {
    if (
      !report.modules.some(
        ({ source }) =>
          source.startsWith(`${root}/`) && SCRIPT_FILE.test(source),
      )
    ) {
      throw new Error(
        `dependency-cruiser found no modules under ${path.join(options.packageRoot, root)}; the architecture check would pass vacuously`,
      );
    }
  }

  return {
    modulesCruised: report.summary.totalCruised,
    errorCount: report.summary.error,
    report: renderViolations(report.summary.violations, rules),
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
  const requiredFixtures = [
    ...architecture.boundaries.map((boundary) => ({
      label: `boundary "${boundary.name}"`,
      prefix: fixtureFilePrefix(boundary),
    })),
    ...architecture.owners.map((owner) => ({
      label: `owner "${owner.name}"`,
      prefix: ownerFixturePrefix(owner),
    })),
  ];
  if (requiredFixtures.length === 0) {
    throw new Error(
      "cruiseArchitectureFixtures was called for a package that declares no layer boundaries or owners",
    );
  }

  const entries = await readdir(fixtureDirectory);
  const fixtureFiles = entries
    .filter((entry) => entry.endsWith(".ts") || entry.endsWith(".tsx"))
    .sort();
  if (fixtureFiles.length === 0) {
    throw new Error(`no negative fixtures found in ${fixtureDirectory}`);
  }

  for (const { label, prefix } of requiredFixtures) {
    if (!fixtureFiles.some((file) => file.startsWith(prefix))) {
      throw new Error(
        `${label} has no negative fixture; add ${fixtureRoot}/${prefix}<what-it-does>.ts`,
      );
    }
  }
  const prefixes = requiredFixtures.map(({ prefix }) => prefix);
  for (const file of fixtureFiles) {
    if (!prefixes.some((prefix) => file.startsWith(prefix))) {
      throw new Error(
        `fixture ${fixtureRoot}/${file} does not match any boundary or owner; expected a name starting with one of ${prefixes.join(", ")}`,
      );
    }
  }

  const cruised = await cruise(
    fixtureFiles.map((file) => `${fixtureRoot}/${file}`),
    {
      ...baseOptions(options.packageRoot, architecture, [
        ...sourceRootsOf(architecture),
        fixtureRoot,
      ]),
      ruleSet: { forbidden: fixtureRules(architecture, fixtureRoot) },
    },
  );
  const report = parseCruiseReport(cruised.output);
  const violatedRuleNames = [
    ...new Set(
      report.summary.violations.map((violation) => violation.rule.name),
    ),
  ].sort();
  return {
    fixtureFiles,
    errorCount: report.summary.error,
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
