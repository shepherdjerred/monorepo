import { stat } from "node:fs/promises";
import path from "node:path";
import type { ICruiseOptions } from "dependency-cruiser";
import type { ResolvedArchitecture } from "#src/definition.ts";

/** A file whose imports are analysed, unlike JSON reached through an import. */
export const SCRIPT_FILE = /\.[cm]?[jt]sx?$/u;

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
