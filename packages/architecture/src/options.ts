import { stat } from "node:fs/promises";
import path from "node:path";
import type { ICruiseOptions } from "dependency-cruiser";
import type { ResolvedArchitecture } from "#src/definition.ts";

/** A file whose imports are analysed, unlike JSON reached through an import. */
export const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|astro)$/u;

/**
 * The cruise reports every edge kind, including `import type`. A boundary with
 * `typeImports: "exempt"` is applied to the result, in `type-imports.ts`, which
 * also says why dependency-cruiser's own `type-only` label is not used.
 *
 * `tsPreCompilationDeps: true` keeps `import type` edges in the graph whether or
 * not dependency-cruiser loads its TypeScript extractor. Without it a run with
 * the extractor drops them and one without keeps them, so a cycle closed by a
 * type import passed locally and failed only in CI.
 *
 * `exportsFields`/`conditionNames` are what let enhanced-resolve follow the
 * `#subpath/*` imports several packages here declare.
 */
export function baseOptions(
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
export async function requireDirectory(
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

/** Every declared source root has to exist. */
export async function requireSourceRoots(
  packageRoot: string,
  roots: readonly string[],
): Promise<void> {
  for (const root of roots) {
    await requireDirectory(path.join(packageRoot, root), "source root");
  }
}

/**
 * Every source root has to hold a module the cruise found. With several roots
 * the others would hide an empty one.
 */
export function requireModules(
  packageRoot: string,
  roots: readonly string[],
  modules: readonly string[],
): void {
  for (const root of roots) {
    if (
      !modules.some(
        (module) => module.startsWith(`${root}/`) && SCRIPT_FILE.test(module),
      )
    ) {
      throw new Error(
        `dependency-cruiser found no modules under ${path.join(packageRoot, root)}; the architecture check would pass vacuously`,
      );
    }
  }
}
