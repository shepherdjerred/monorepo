#!/usr/bin/env bun
/**
 * Enforce workspace dependency convergence across the monorepo:
 * 1. Catalog enforcement: workspace manifests referencing a dependency present
 *    in root `catalog` (or `workspaces.catalog`) must use `"catalog:"`.
 * 2. Cross-workspace version convergence: third-party npm dependencies
 *    (excluding `workspace:` and `catalog:`) must use one spec across manifests.
 *
 * Pre-existing divergences live in the shrink-only `config/dep-alignment-baseline.json`.
 */
import path from "node:path";
import { z } from "zod";

export const BASELINE_FILE = "config/dep-alignment-baseline.json";

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const StringRecordSchema = z.record(z.string(), z.string());
const RootManifestSchema = z.looseObject({
  workspaces: z.union([
    z.array(z.string()),
    z.looseObject({
      packages: z.array(z.string()),
      catalog: StringRecordSchema.optional(),
    }),
  ]),
  catalog: StringRecordSchema.optional(),
});
const PackageManifestSchema = z.looseObject({
  dependencies: StringRecordSchema.optional(),
  devDependencies: StringRecordSchema.optional(),
  peerDependencies: StringRecordSchema.optional(),
  optionalDependencies: StringRecordSchema.optional(),
});
const BaselineSchema = z.object({
  $comment: z.string().optional(),
  nonCatalogUsages: z.record(z.string(), StringRecordSchema),
  divergentSpecs: z.record(
    z.string(),
    z.record(z.string(), z.array(z.string())),
  ),
});

export type DepAlignmentBaseline = z.infer<typeof BaselineSchema>;

export type LiveAlignmentSnapshot = {
  readonly manifestCount: number;
  readonly catalogCount: number;
  readonly nonCatalogUsages: Record<string, Record<string, string>>;
  readonly divergentSpecs: Record<string, Record<string, string[]>>;
};

type ManifestScanContext = {
  readonly manifestErrors: string[];
  readonly catalog: Readonly<Record<string, string>>;
  readonly nonCatalogUsages: Map<string, Map<string, string>>;
  readonly specsByDep: Map<string, Map<string, string[]>>;
};

type DivergentSpecMap = Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
>;

function sortRecord<T>(input: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(input).toSorted(([a], [b]) => a.localeCompare(b)),
  );
}

export function readRootWorkspaceConfig(manifestText: string): {
  patterns: string[];
  catalog: Record<string, string>;
} {
  const parsed = RootManifestSchema.parse(JSON.parse(manifestText));
  const { workspaces, catalog } = parsed;
  if (Array.isArray(workspaces))
    return { patterns: workspaces, catalog: catalog ?? {} };
  return {
    patterns: workspaces.packages,
    catalog: { ...workspaces.catalog, ...catalog },
  };
}

async function workspaceDirectories(
  root: string,
  patterns: readonly string[],
): Promise<string[]> {
  const directories = new Set<string>();
  for (const pattern of patterns) {
    if (!/[*?[\]{}]/u.test(pattern)) {
      directories.add(pattern);
      continue;
    }
    for await (const match of new Bun.Glob(`${pattern}/package.json`).scan({
      cwd: root,
      onlyFiles: true,
    })) {
      directories.add(path.dirname(match));
    }
  }
  return [...directories].toSorted((a, b) => a.localeCompare(b));
}

function recordFieldDeps(
  locationPrefix: string,
  deps: Readonly<Record<string, string>>,
  isRootManifest: boolean,
  context: ManifestScanContext,
): void {
  for (const [depName, spec] of Object.entries(deps)) {
    // A renamed SDK can escape the same-name divergence check entirely.
    if (depName === "@opentelemetry/sdk-trace-base") {
      context.manifestErrors.push(
        `${locationPrefix} still declares ${depName}. Use @opentelemetry/sdk-trace with the v3 processor options.`,
      );
    }
    if (spec.startsWith("workspace:")) continue;
    if (!isRootManifest && spec !== "catalog:" && depName in context.catalog) {
      const byLocation =
        context.nonCatalogUsages.get(depName) ?? new Map<string, string>();
      byLocation.set(locationPrefix, spec);
      context.nonCatalogUsages.set(depName, byLocation);
    }
    if (spec.startsWith("catalog:")) continue;
    const bySpec =
      context.specsByDep.get(depName) ?? new Map<string, string[]>();
    const locations = bySpec.get(spec) ?? [];
    locations.push(locationPrefix);
    bySpec.set(spec, locations);
    context.specsByDep.set(depName, bySpec);
  }
}

function recordManifestDeps(
  relativePath: string,
  manifestText: string,
  isRootManifest: boolean,
  context: ManifestScanContext,
): void {
  const manifest = PackageManifestSchema.parse(JSON.parse(manifestText));
  for (const field of dependencyFields) {
    const deps = manifest[field];
    if (deps !== undefined) {
      recordFieldDeps(
        `${relativePath}#${field}`,
        deps,
        isRootManifest,
        context,
      );
    }
  }
}

export async function scanLiveAlignment(
  root: string,
): Promise<{ snapshot: LiveAlignmentSnapshot; manifestErrors: string[] }> {
  const rootManifestText = await Bun.file(`${root}/package.json`).text();
  const { patterns, catalog } = readRootWorkspaceConfig(rootManifestText);
  const directories = await workspaceDirectories(root, patterns);
  const context: ManifestScanContext = {
    manifestErrors: [],
    catalog,
    nonCatalogUsages: new Map<string, Map<string, string>>(),
    specsByDep: new Map<string, Map<string, string[]>>(),
  };

  recordManifestDeps("package.json", rootManifestText, true, context);
  for (const directory of directories) {
    const relativePath = `${directory}/package.json`;
    const file = Bun.file(`${root}/${relativePath}`);
    if (!(await file.exists())) {
      context.manifestErrors.push(
        `${relativePath} is listed in root workspaces but does not exist`,
      );
      continue;
    }
    recordManifestDeps(relativePath, await file.text(), false, context);
  }

  const nonCatalogRecord = Object.fromEntries(
    [...context.nonCatalogUsages].map(([dep, byLoc]) => [
      dep,
      sortRecord(Object.fromEntries(byLoc)),
    ]),
  );
  const divergentRecord = Object.fromEntries(
    [...context.specsByDep]
      .filter(([, bySpec]) => bySpec.size > 1)
      .map(([dep, bySpec]) => [
        dep,
        sortRecord(
          Object.fromEntries(
            [...bySpec].map(([spec, locs]) => [
              spec,
              locs.toSorted((a, b) => a.localeCompare(b)),
            ]),
          ),
        ),
      ]),
  );
  return {
    snapshot: {
      manifestCount: directories.length + 1,
      catalogCount: Object.keys(catalog).length,
      nonCatalogUsages: sortRecord(nonCatalogRecord),
      divergentSpecs: sortRecord(divergentRecord),
    },
    manifestErrors: context.manifestErrors,
  };
}

export function parseBaseline(text: string): DepAlignmentBaseline {
  return BaselineSchema.parse(JSON.parse(text));
}

function compareNonCatalog(
  live: Readonly<Record<string, Readonly<Record<string, string>>>>,
  baseline: Readonly<Record<string, Readonly<Record<string, string>>>>,
): string[] {
  const newErrors = Object.entries(live).flatMap(([dep, liveLocs]) =>
    Object.entries(liveLocs).flatMap(([loc, spec]) => {
      const base = baseline[dep]?.[loc];
      if (base === undefined) {
        return [
          `[catalog] "${dep}" is in the root catalog, but ${loc} uses "${spec}" instead of "catalog:"`,
        ];
      }
      return base === spec
        ? []
        : [
            `[catalog] "${dep}" at ${loc} changed spec from baselined "${base}" to "${spec}" — align to "catalog:" instead of editing the baselined divergence`,
          ];
    }),
  );
  const staleErrors = Object.entries(baseline).flatMap(([dep, baseLocs]) => {
    const liveLocs = live[dep];
    if (liveLocs === undefined || Object.keys(baseLocs).length === 0) {
      return [
        `[stale baseline] nonCatalogUsages["${dep}"] is no longer non-catalog — remove it from ${BASELINE_FILE}`,
      ];
    }
    return Object.keys(baseLocs)
      .filter((loc) => !(loc in liveLocs))
      .map(
        (loc) =>
          `[stale baseline] nonCatalogUsages["${dep}"]["${loc}"] is now aligned or removed — shrink ${BASELINE_FILE}`,
      );
  });
  return [...newErrors, ...staleErrors];
}

function newSpecLocationsErrors(
  depName: string,
  liveSpecs: Readonly<Record<string, readonly string[]>>,
  baseSpecs: Readonly<Record<string, readonly string[]>>,
): string[] {
  const allBaselinedLocations = new Set(Object.values(baseSpecs).flat());
  return Object.entries(liveSpecs).flatMap(([spec, liveLocs]) => {
    const baseLocs = baseSpecs[spec];
    if (baseLocs === undefined) {
      return [
        `[divergent] "${depName}" gained a new divergent spec "${spec}" at ${liveLocs.join(", ")}`,
      ];
    }
    return liveLocs
      .filter((loc) => !allBaselinedLocations.has(loc))
      .map(
        (loc) =>
          `[divergent] "${depName}" added a new workspace location ${loc} with divergent spec "${spec}"`,
      );
  });
}

function staleSpecLocationsErrors(
  depName: string,
  liveSpecs: Readonly<Record<string, readonly string[]>>,
  baseSpecs: Readonly<Record<string, readonly string[]>>,
): string[] {
  return Object.entries(baseSpecs).flatMap(([spec, baseLocs]) => {
    const liveLocs = liveSpecs[spec];
    if (liveLocs === undefined || baseLocs.length === 0) {
      return [
        `[stale baseline] divergentSpecs["${depName}"]["${spec}"] is no longer present — shrink ${BASELINE_FILE}`,
      ];
    }
    const liveSet = new Set(liveLocs);
    return baseLocs
      .filter((loc) => !liveSet.has(loc))
      .map(
        (loc) =>
          `[stale baseline] divergentSpecs["${depName}"]["${spec}"] no longer includes ${loc} — shrink ${BASELINE_FILE}`,
      );
  });
}

function compareDivergentSpecs(
  live: DivergentSpecMap,
  baseline: DivergentSpecMap,
): string[] {
  const errors: string[] = [];
  for (const [depName, liveSpecs] of Object.entries(live)) {
    const baseSpecs = baseline[depName];
    if (baseSpecs === undefined) {
      const summary = Object.entries(liveSpecs)
        .map(([spec, locs]) => `"${spec}" (${String(locs.length)})`)
        .join(", ");
      errors.push(
        `[divergent] "${depName}" has divergent version specs across workspaces: ${summary} — converge onto a single spec`,
      );
      continue;
    }
    errors.push(...newSpecLocationsErrors(depName, liveSpecs, baseSpecs));
  }
  for (const [depName, baseSpecs] of Object.entries(baseline)) {
    const liveSpecs = live[depName];
    if (liveSpecs === undefined || Object.keys(baseSpecs).length === 0) {
      errors.push(
        `[stale baseline] divergentSpecs["${depName}"] has converged — remove it from ${BASELINE_FILE}`,
      );
      continue;
    }
    errors.push(...staleSpecLocationsErrors(depName, liveSpecs, baseSpecs));
  }
  return errors;
}

export function evaluateAlignment(
  snapshot: LiveAlignmentSnapshot,
  baseline: DepAlignmentBaseline,
): string[] {
  return [
    ...compareNonCatalog(snapshot.nonCatalogUsages, baseline.nonCatalogUsages),
    ...compareDivergentSpecs(snapshot.divergentSpecs, baseline.divergentSpecs),
  ];
}

export async function collectErrors(root: string): Promise<string[]> {
  const { snapshot, manifestErrors } = await scanLiveAlignment(root);
  const baselineFile = Bun.file(`${root}/${BASELINE_FILE}`);
  const baseline: DepAlignmentBaseline = (await baselineFile.exists())
    ? parseBaseline(await baselineFile.text())
    : { nonCatalogUsages: {}, divergentSpecs: {} };
  return [...manifestErrors, ...evaluateAlignment(snapshot, baseline)];
}

export function formatBaseline(snapshot: LiveAlignmentSnapshot): string {
  return `${JSON.stringify(
    {
      $comment:
        "Shrink-only baseline for scripts/checks/deps/check-dep-alignment.ts. Never add entries or widen specs; remove entries as workspaces converge onto catalog: or a single spec.",
      nonCatalogUsages: snapshot.nonCatalogUsages,
      divergentSpecs: snapshot.divergentSpecs,
    },
    null,
    2,
  )}\n`;
}

function reportErrors(header: string, errors: readonly string[]): number {
  console.error(header);
  for (const error of errors) console.error(`  - ${error}`);
  return 1;
}

export async function runWriteShrink(root: string): Promise<number> {
  const { snapshot, manifestErrors } = await scanLiveAlignment(root);
  if (manifestErrors.length > 0) {
    return reportErrors("check-dep-alignment: FAIL", manifestErrors);
  }
  const baselineFile = Bun.file(`${root}/${BASELINE_FILE}`);
  if (await baselineFile.exists()) {
    const existing = parseBaseline(await baselineFile.text());
    const nonStale = evaluateAlignment(snapshot, existing).filter(
      (error) => !error.startsWith("[stale baseline]"),
    );
    if (nonStale.length > 0) {
      return reportErrors(
        "check-dep-alignment: --write-shrink refused because new violations exist:",
        nonStale,
      );
    }
  }
  await Bun.write(baselineFile, formatBaseline(snapshot));
  console.log(`check-dep-alignment: wrote ${BASELINE_FILE}`);
  return 0;
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, "../../..");
  if (process.argv.includes("--write-shrink")) {
    process.exit(await runWriteShrink(root));
  }
  const errors = await collectErrors(root);
  if (errors.length > 0) {
    process.exit(reportErrors("check-dep-alignment: FAIL", errors));
  }
  const { snapshot } = await scanLiveAlignment(root);
  const nonCatalogCount = Object.values(snapshot.nonCatalogUsages).reduce(
    (sum, entries) => sum + Object.keys(entries).length,
    0,
  );
  console.log(
    `check-dep-alignment: ${String(snapshot.manifestCount)} manifests, ${String(snapshot.catalogCount)} catalog deps (${String(nonCatalogCount)} baselined non-catalog usages, ${String(Object.keys(snapshot.divergentSpecs).length)} baselined divergent deps)`,
  );
}
