import {
  cruise,
  getAvailableTranspilers,
  type IAvailableTranspiler,
} from "dependency-cruiser";
import { z } from "zod";
import { withAstroWorkspace } from "#src/astro-workspace.ts";
import { resolveArchitecture, sourceRootsOf } from "#src/definition.ts";
import {
  baseOptions,
  requireModules,
  requireSourceRoots,
  SCRIPT_FILE,
} from "#src/options.ts";

/**
 * The two report fields a graph needs. `dependencyTypes` is left out on
 * purpose: every edge kind counts, as it does for the boundary rules (see
 * `baseOptions`).
 */
const GraphReportSchema = z.object({
  modules: z.array(
    z.object({
      source: z.string(),
      dependencies: z.array(z.object({ resolved: z.string() })),
    }),
  ),
});

export type ModuleGraph = {
  /** Every module found under the source roots, package-root-relative, sorted. */
  modules: string[];
  /** Unique pairs of two different `modules`. Every edge kind counts. */
  edges: [importer: string, imported: string][];
};

/**
 * Without a `typescript` it supports, dependency-cruiser reads TypeScript with
 * another parser and finds slightly fewer edges. The architecture check can
 * live with that; a number compared with a committed baseline cannot.
 */
export function requireTypeScriptExtractor(
  transpilers: readonly IAvailableTranspiler[],
): void {
  const typescript = transpilers.find(({ name }) => name === "typescript");
  if (typescript?.available !== true) {
    throw new Error(
      `dependency-cruiser cannot load its TypeScript extractor (it needs typescript ${typescript?.version ?? "of any version"}), so its edge counts would not match the recorded ones; check which version node_modules/.bun/node_modules/typescript links to`,
    );
  }
}

/** Machine-written trees: not authored modules, and slow to parse. */
const GENERATED = String.raw`(^|/)generated/`;

/**
 * Cruise a package's source roots as one graph, with the options the
 * architecture check uses and without `generated/` directories. Throws when a
 * source root is missing or holds no module, as the check does.
 */
export async function cruiseModuleGraph(options: {
  packageRoot: string;
  definition: unknown;
  /** Regex source for test filenames already excluded by the caller.
   * Keep the full graph when needed to validate a root. */
  testFileSuffix?: string;
}): Promise<ModuleGraph> {
  requireTypeScriptExtractor(getAvailableTranspilers());
  const architecture = resolveArchitecture(options.definition);
  const roots = sourceRootsOf(architecture);
  await requireSourceRoots(options.packageRoot, roots);

  // A second root can contain only tests (for example scripts/onepassword).
  // Match the end of a file path so a directory named like a test still works.
  const suffix = roots.length === 1 ? options.testFileSuffix : undefined;
  const report = await withAstroWorkspace(
    {
      packageRoot: options.packageRoot,
      roots,
      tsConfigFileName: architecture.tsConfigFileName,
    },
    async ({ baseDir, restorePath }) => {
      const shared = baseOptions(baseDir, architecture, roots);
      if (suffix !== undefined) {
        shared.includeOnly.path += `(?!.*(?:${suffix}))`;
      }
      const cruised = await cruise([...roots], {
        ...shared,
        exclude: { path: [shared.exclude.path, GENERATED] },
        validate: false,
      });
      if (typeof cruised.output !== "string") {
        throw new TypeError(
          "dependency-cruiser's JSON reporter returned a non-string result",
        );
      }
      const parsed = GraphReportSchema.parse(JSON.parse(cruised.output));
      return {
        modules: parsed.modules.map(({ source, dependencies }) => ({
          source: restorePath(source),
          dependencies: dependencies.map(({ resolved }) => ({
            resolved: restorePath(resolved),
          })),
        })),
      };
    },
  );
  const modules = report.modules.map(({ source }) => source).sort();
  // Preserve the exact empty-root check if the filter removed the only script.
  if (suffix !== undefined && !modules.some((file) => SCRIPT_FILE.test(file))) {
    return cruiseModuleGraph({
      packageRoot: options.packageRoot,
      definition: options.definition,
    });
  }
  requireModules(options.packageRoot, roots, modules);
  const known = new Set(modules);
  const edges: ModuleGraph["edges"] = report.modules.flatMap(
    ({ source, dependencies }) =>
      [...new Set(dependencies.map(({ resolved }) => resolved))]
        .filter((resolved) => resolved !== source && known.has(resolved))
        .map((resolved): [string, string] => [source, resolved]),
  );
  return { modules, edges };
}
