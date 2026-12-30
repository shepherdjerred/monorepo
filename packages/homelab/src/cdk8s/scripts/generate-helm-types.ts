#!/usr/bin/env bun

/**
 * Generate TypeScript types for Helm charts used in the cdk8s application.
 * This script is specific to the cdk8s project and uses the helm-types library.
 *
 * Modes:
 *   (default)  Regenerate `generated/helm/` in place from the chart versions in
 *              `packages/version-catalog/src/catalog.json`.
 *   --check    Regenerate into a throwaway dir and FAIL (exit 1) if the result
 *              differs from the committed `generated/helm/` tree — without
 *              mutating it. Runs in CI as the `helm-types-drift-check`
 *              Woodpecker step (PR-only, self-scoped to generator-input
 *              changes), so a catalog chart bump that wasn't regenerated
 *              fails its PR instead of drifting silently.
 */

// Using string concatenation instead of node:path
import { format } from "oxfmt";
import {
  convertToTypeScriptInterface,
  fetchHelmChart,
  generateTypeScriptCode,
  type HelmValue,
  type JSONSchemaProperty,
  type TypeScriptInterface,
} from "@shepherdjerred/helm-types";
import {
  parseChartInfoFromVersions,
  type ChartInfo,
} from "./parse-helm-charts.ts";

const VERSION_CATALOG_FILE = "../../../version-catalog/src/catalog.json";
const OUTPUT_DIR = "generated/helm";
// Throwaway dir used by --check so the committed tree is never mutated. Kept as
// a sibling of OUTPUT_DIR under `generated/` and wiped before and after each
// run (CI runs it in an ephemeral container, so a leftover dir is only ever a
// transient local artifact).
const CHECK_DIR = "generated/helm-types-check";
const OXFMT_OPTIONS = { printWidth: 80, sortPackageJson: false } as const;

async function main() {
  const checkMode = Bun.argv.includes("--check");

  try {
    if (checkMode) {
      await checkHelmTypes();
    } else {
      console.log("🚀 Starting Helm chart TypeScript type generation...");
      await generateHelmTypes(OUTPUT_DIR);
    }
  } catch (error) {
    console.error("💥 Type generation failed:", error);
    process.exit(1);
  }
}

// Chart registries (registry.k8s.io in particular) enforce *per-minute* request
// quotas: a 429 clears only when the quota window rolls over. A flat 3s x 3
// backoff gave up ~21s in — still inside that window — so a single quota blip
// failed the whole deploy-paths gate on an otherwise-correct tree. Back off
// exponentially so the retries outlast a full minute (5s + 10s + 20s + 40s =
// 75s of waiting at minimum, before jitter).
const MAX_FETCH_ATTEMPTS = 5;
const RETRY_BASE_BACKOFF_MS = 5000;
const RETRY_MAX_BACKOFF_MS = 60_000;
// Charts are fetched sequentially, so a genuine registry outage would otherwise
// spend the full per-chart backoff on every chart and blow the step's 30 minute
// timeout — turning a precise "registry unreachable" error into an opaque
// timeout. Cap the waiting across the whole run: blips (one or two charts) get
// the full backoff, an outage fails fast and loudly.
const RETRY_TOTAL_BUDGET_MS = 5 * 60_000;

/**
 * Delay before retry `attempt` (1-based: the wait *after* the attempt-th
 * failure). Exponential from {@link RETRY_BASE_BACKOFF_MS}, capped at
 * {@link RETRY_MAX_BACKOFF_MS}, with up to +25% jitter so concurrent builds
 * pulling the same charts do not retry in lockstep and re-collide on the same
 * quota window. `jitterFraction` is supplied by the caller (in [0, 1)) to keep
 * this pure and testable; jitter only ever lengthens a wait, so the minimum
 * total backoff is guaranteed.
 */
export function helmFetchRetryDelayMs(
  attempt: number,
  jitterFraction: number,
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(
      `retry attempt must be a positive integer, got ${attempt.toString()}`,
    );
  }
  if (!(jitterFraction >= 0 && jitterFraction < 1)) {
    throw new Error(
      `jitterFraction must be in [0, 1), got ${jitterFraction.toString()}`,
    );
  }
  const exponential = RETRY_BASE_BACKOFF_MS * 2 ** (attempt - 1);
  const capped = Math.min(exponential, RETRY_MAX_BACKOFF_MS);
  return Math.round(capped * (1 + 0.25 * jitterFraction));
}

async function generateChartWithRetries(
  chart: ChartInfo,
  outputDir: string,
  budget: { retryWaitSpentMs: number },
): Promise<boolean> {
  console.log(`\n🔍 Processing ${chart.name}...`);
  for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt++) {
    try {
      await generateChartTypes(chart, outputDir);
      console.log(`✅ Generated types for ${chart.name}`);
      return true;
    } catch (error) {
      if (attempt >= MAX_FETCH_ATTEMPTS) {
        console.error(
          `❌ Failed to process ${chart.name} after ${MAX_FETCH_ATTEMPTS.toString()} attempts:`,
          error,
        );
        return false;
      }
      const delayMs = helmFetchRetryDelayMs(attempt, Math.random());
      if (budget.retryWaitSpentMs + delayMs > RETRY_TOTAL_BUDGET_MS) {
        console.error(
          `❌ Giving up on ${chart.name} at attempt ${attempt.toString()}: this run has spent its ${Math.round(RETRY_TOTAL_BUDGET_MS / 1000).toString()}s retry budget, so the chart registries are down rather than rate limiting:`,
          error,
        );
        return false;
      }
      budget.retryWaitSpentMs += delayMs;
      console.warn(
        `⚠️  Attempt ${attempt.toString()}/${MAX_FETCH_ATTEMPTS.toString()} for ${chart.name} failed; retrying in ${Math.round(delayMs / 1000).toString()}s...`,
      );
      await Bun.sleep(delayMs);
    }
  }
  return false;
}

async function finalizeGeneratedTypes(
  charts: readonly ChartInfo[],
  outputDir: string,
): Promise<void> {
  // Regenerate the index from the type files that actually exist on disk (every
  // expected chart, freshly generated or retained from a prior run).
  const indexFiles: string[] = [];
  for (const chart of charts) {
    if (await Bun.file(`${outputDir}/${chart.name}.types.ts`).exists()) {
      indexFiles.push(`${chart.name}.types.ts`);
    }
  }
  if (indexFiles.length === 0) {
    return;
  }

  await generateIndexFile(indexFiles, outputDir);
  await Bun.write(
    `${outputDir}/${CHART_VALUES_MAP_FILE}`,
    chartValuesMapSource(
      indexFiles.map((file) => file.replace(".types.ts", "")),
    ),
  );
  console.log(
    `\n✅ Generated index.ts with ${indexFiles.length.toString()} exports`,
  );

  // Format programmatically with oxfmt using the repository's formatting
  // options (printWidth: 80, sortPackageJson: false). The CLI skips
  // `**/generated/**` via root `.oxfmtrc.json`, while the programmatic API
  // formats generated files directly and stays identical to the repo gate.
  // This MUST succeed: leaving the raw interface generator output (which
  // wraps differently) would commit files that drift against the committed tree.
  console.log("\n🎨 Running oxfmt on generated files...");
  await formatGeneratedTypeFiles(outputDir);
  console.log("✅ oxfmt formatting completed");

  // Sanity-check that the generated type files are valid standalone
  // TypeScript. `--ignoreConfig` is required: passing files on the command
  // line while a tsconfig.json is present is a hard error (TS5112) otherwise.
  // We check only `*.types.ts` (self-contained type declarations) — `index.ts`
  // re-exports with `.ts` extensions, which need the project's
  // `allowImportingTsExtensions` and is validated by the cdk8s project
  // typecheck. This is a fast guardrail that the generator didn't emit broken
  // syntax/types; the project typecheck remains the authoritative strict check.
  console.log("\n🔧 Running TypeScript compilation check...");
  const tscProc = Bun.spawn(
    [
      "sh",
      "-c",
      'bun x --no-install tsc --noEmit --skipLibCheck --ignoreConfig "$1"/*.types.ts',
      "_",
      outputDir,
    ],
    { stdio: ["inherit", "inherit", "inherit"], windowsHide: true },
  );
  const tscExitCode = await tscProc.exited;
  if (tscExitCode !== 0) {
    throw new Error(
      `generated types failed tsc (exit ${tscExitCode.toString()}) — the generator emitted invalid TypeScript`,
    );
  }
  console.log("✅ TypeScript compilation check passed");
  console.log(`📁 ${indexFiles.length.toString()} type files in ${outputDir}`);
  console.log(`🔍 Files validated with oxfmt, tsc`);
}

async function generateHelmTypes(outputDir: string) {
  // Do NOT wipe the output directory: chart fetches hit the network and can
  // flake transiently. A blanket `rm -rf` followed by per-chart regeneration
  // means a single flaky fetch silently deletes a committed type file (the
  // historical promtail/kube-prometheus-stack drift). Instead, write each file
  // in place, keep existing files on failure, prune only charts that no longer
  // exist in the version catalog, and fail the whole run if any chart could not be
  // generated — so a partial/destructive tree is never produced.
  //
  // (--check passes a fresh, empty throwaway dir here, so there is nothing to
  // wipe and nothing to preserve — the no-wipe invariant only matters for the
  // committed OUTPUT_DIR.)
  await Bun.$`mkdir -p ${outputDir}`.quiet();

  // Parse chart information from the version catalog.
  console.log(`📋 Parsing chart information from ${VERSION_CATALOG_FILE}...`);
  const charts = await parseChartInfoFromVersions(VERSION_CATALOG_FILE);

  if (charts.length === 0) {
    console.log("⚠️  No Helm charts found in versions file");
    return;
  }

  console.log(`✅ Found ${charts.length.toString()} Helm charts:`);
  charts.forEach((chart) => {
    console.log(`   - ${chart.name} (${chart.version}) from ${chart.repoUrl}`);
  });

  // Generate types for each chart, retrying transient (network) fetch failures.
  const failures: string[] = [];
  const budget = { retryWaitSpentMs: 0 };

  for (const chart of charts) {
    if (!(await generateChartWithRetries(chart, outputDir, budget))) {
      failures.push(chart.name);
    }
  }

  // Prune type files for charts no longer present in the catalog (deterministic,
  // based on the catalog rather than fetch success).
  await pruneStaleTypeFiles(
    charts.map((c) => c.name),
    outputDir,
  );

  await finalizeGeneratedTypes(charts, outputDir);
  console.log("\n🎉 Helm chart type generation completed!");

  // Fail loudly if any chart could not be generated. The committed files for
  // those charts (if any) are left untouched, but the run is not "clean" — so
  // callers (CI gate, local regeneration) must not treat the tree as fresh.
  if (failures.length > 0) {
    throw new Error(
      `Failed to generate types for ${failures.length.toString()} chart(s): ${failures.join(", ")}. Existing files for these charts were left in place.`,
    );
  }
}

/**
 * --check: regenerate into a throwaway dir and compare against the committed
 * tree. Exits non-zero (with the exact fix command) if they differ, so a chart
 * version bump that wasn't accompanied by `bun run generate-helm-types` fails
 * CI. The committed `generated/helm/` is never touched.
 */
async function checkHelmTypes() {
  console.log(
    "🔍 Checking committed Helm types against what the version catalog produces...",
  );
  await Bun.$`rm -rf ${CHECK_DIR}`.quiet();
  let drift: string[];
  try {
    await generateHelmTypes(CHECK_DIR);
    drift = await compareTypeDirs(OUTPUT_DIR, CHECK_DIR);
  } finally {
    // Clean up HERE, before the drift check below: `process.exit()` does not
    // run finally blocks, so cleaning up after the exit would leak the
    // throwaway dir on the drift path.
    await Bun.$`rm -rf ${CHECK_DIR}`.quiet();
  }

  if (drift.length > 0) {
    console.error("\n❌ Committed Helm types are out of date:\n");
    for (const entry of drift) {
      console.error(`   - ${entry}`);
    }
    console.error(
      "\nThe committed generated/helm/ tree does not match what packages/version-catalog/src/catalog.json produces.\n" +
        "Fix: run `bun run generate-helm-types` in packages/homelab/src/cdk8s, then\n" +
        "commit packages/homelab/src/cdk8s/generated/helm/.\n",
    );
    process.exit(1);
  }
  console.log(
    "\n✅ Committed Helm types are in sync with packages/version-catalog/src/catalog.json",
  );
}

/** List the generated `.ts` files (chart types + index) in a directory. */
async function listTypeFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for await (const file of new Bun.Glob("*.ts").scan({
    cwd: dir,
    onlyFiles: true,
  })) {
    files.push(file);
  }
  return files.toSorted();
}

/** Format every generated `.ts` file in `outputDir` with oxfmt. */
async function formatGeneratedTypeFiles(outputDir: string): Promise<void> {
  const files = await listTypeFiles(outputDir);
  for (const file of files) {
    const filePath = `${outputDir}/${file}`;
    const source = await Bun.file(filePath).text();
    const result = await format(filePath, source, OXFMT_OPTIONS);
    if (result.errors.length > 0) {
      throw new Error(
        `oxfmt failed for ${filePath}: ${result.errors.map((error) => error.message).join("; ")} — generated types would not match the repo's formatting`,
      );
    }
    await Bun.write(filePath, result.code);
  }
}

/**
 * Compare the committed type dir against a freshly generated one. Reports stale
 * files (committed but no longer generated), missing files (generated but not
 * committed), and content drift.
 */
async function compareTypeDirs(
  committedDir: string,
  freshDir: string,
): Promise<string[]> {
  const drift: string[] = [];
  const committed = new Set(await listTypeFiles(committedDir));
  const fresh = new Set(await listTypeFiles(freshDir));

  for (const name of [...new Set([...committed, ...fresh])].toSorted()) {
    if (committed.has(name) && !fresh.has(name)) {
      drift.push(
        `${name}: committed but no longer generated (stale — delete it)`,
      );
      continue;
    }
    if (!committed.has(name) && fresh.has(name)) {
      drift.push(`${name}: generated but not committed (add it)`);
      continue;
    }
    const committedText = await Bun.file(`${committedDir}/${name}`).text();
    const freshText = await Bun.file(`${freshDir}/${name}`).text();
    if (committedText !== freshText) {
      drift.push(`${name}: content differs from committed`);
    }
  }
  return drift;
}

/**
 * Generate types for any Helm chart
 */
async function generateChartTypes(chart: ChartInfo, outputDir: string) {
  console.log(`  📊 Fetching Helm values for ${chart.name}...`);

  // Fetch the actual Helm chart values, schema, and comments
  const chartData: {
    values: HelmValue;
    schema: JSONSchemaProperty | null;
    yamlComments: Map<string, string>;
  } = await fetchHelmChart(
    chart,
    chart.digest === undefined ? undefined : { expectedDigest: chart.digest },
  );
  const { values: helmValues, schema, yamlComments } = chartData;

  // Debug logging for main script
  console.log(
    `  🔍 Found ${Object.keys(helmValues).length.toString()} top-level properties`,
  );
  if (Object.keys(helmValues).length <= 5) {
    console.log(`  🔍 Keys: ${Object.keys(helmValues).join(", ")}`);
  }

  if (Object.keys(helmValues).length === 0) {
    console.warn(
      `  ⚠️  No values found for ${chart.name}, generating empty interface`,
    );

    // Generate minimal type for charts with no values
    const code = `// Generated TypeScript types for ${chart.name} Helm chart

export type ${capitalizeFirst(chart.name).replaceAll("-", "")}HelmValues = object;

export type ${capitalizeFirst(chart.name).replaceAll("-", "")}HelmParameters = {
  [key: string]: string;
};
`;

    const filePath = `${outputDir}/${chart.name}.types.ts`;
    await Bun.write(filePath, code);
    return;
  }

  console.log(`  🏗️  Converting to TypeScript interfaces...`);
  const interfaceName = helmValuesTypeName(chart.name);
  const tsInterface: TypeScriptInterface = convertToTypeScriptInterface({
    values: helmValues,
    interfaceName,
    schema,
    yamlComments,
    chartName: chart.name,
  });
  const code: string = generateTypeScriptCode(tsInterface, chart.name);

  const filePath = `${outputDir}/${chart.name}.types.ts`;
  await Bun.write(filePath, code);
}

/** The name of the values type generated for a chart. */
function helmValuesTypeName(chartName: string): string {
  return `${capitalizeFirst(chartName).replaceAll("-", "")}HelmValues`;
}

const CHART_VALUES_MAP_FILE = "chart-values-map.ts";

/**
 * Source of the map from chart name to its generated values type, which
 * `HelmValuesForChart` indexes. Generated beside the types so a chart added
 * to the catalog is typed without a hand-maintained registration.
 */
export function chartValuesMapSource(chartNames: readonly string[]): string {
  const imports = chartNames
    .map(
      (name) =>
        `import type { ${helmValuesTypeName(name)} } from "./${name}.types.ts";\n`,
    )
    .join("");
  const members = chartNames
    .map((name) => `  ${JSON.stringify(name)}: ${helmValuesTypeName(name)};\n`)
    .join("");
  return `// Auto-generated map from Helm chart name to its values type\n\n${imports}\nexport type HelmChartValuesMap = {\n${members}};\n`;
}

function capitalizeFirst(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Remove `<chart>.types.ts` files for charts that are no longer declared in
 * version catalog. Driven entirely by the catalog (not fetch success), so it never
 * deletes a file just because that chart's fetch flaked.
 */
async function pruneStaleTypeFiles(
  expectedChartNames: string[],
  outputDir: string,
) {
  const expected = new Set(expectedChartNames.map((n) => `${n}.types.ts`));
  const lsOutput = await Bun.$`ls -1 ${outputDir}`.quiet().text();
  for (const entry of lsOutput.split("\n").map((s) => s.trim())) {
    if (entry === "" || !entry.endsWith(".types.ts") || expected.has(entry)) {
      continue;
    }
    console.log(`  🧹 Pruning stale type file: ${entry}`);
    await Bun.$`rm -f ${`${outputDir}/${entry}`}`.quiet();
  }
}

/**
 * Generate index.ts file that re-exports all chart types
 */
async function generateIndexFile(generatedFiles: string[], outputDir: string) {
  let content = "// Auto-generated index file for Helm chart types\n\n";

  for (const file of generatedFiles) {
    const moduleName = file.replace(".types.ts", "");
    content += `export * from "./${moduleName}.types.ts";\n`;
  }

  const indexPath = `${outputDir}/index.ts`;
  await Bun.write(indexPath, content);
}

// Run if this script is executed directly
if (import.meta.main) {
  void main();
}
