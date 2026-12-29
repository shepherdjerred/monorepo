import { readFile } from "node:fs/promises";
import path from "node:path";
import { extractAstroScript } from "#src/astro.ts";
import type { CruiseReport } from "#src/cruise-result.ts";

/**
 * The part of Bun used here, declared for this module only. A package's config
 * pulls this file into its own type-check, and a browser package has no Bun
 * types and must not gain Bun's globals from us.
 */
declare const Bun: {
  Transpiler: new (options: { loader: "ts" | "tsx" }) => {
    scanImports: (code: string) => { path: string }[];
  };
};

/**
 * `import { type A } from` and `export { type A } from`. Bun erases them, but
 * this repository sets `verbatimModuleSyntax`, under which TypeScript and Vite
 * keep the statement and so load the module.
 */
function namesInBraces(source: string, specifier: string): boolean {
  return new RegExp(
    String.raw`\b(?:import|export)\s*\{[^}]*\}\s*from\s*["']${RegExp.escape(specifier)}["']`,
    "u",
  ).test(source);
}

/**
 * Drop the violations of `exemptRules` in which the importer only names
 * types: `import type`, `export type` or an `import("./x").T` type.
 *
 * dependency-cruiser's own `type-only` label is not used. It is missing when
 * the TypeScript version it finds is out of its range, and it is wrong for
 * `import run, { type Options } from`, which loads the module. Bun's parser
 * lists what a file really loads, on every install.
 */
export async function withoutTypeImports(
  packageRoot: string,
  report: CruiseReport,
  exemptRules: ReadonlySet<string>,
): Promise<CruiseReport["summary"]> {
  const { violations } = report.summary;
  const loads = async (from: string, to: string): Promise<boolean> => {
    const edges = report.modules
      .find(({ source }) => source === from)
      ?.dependencies.filter(({ resolved }) => resolved === to);
    if (edges === undefined || edges.length === 0) {
      throw new Error(`dependency-cruiser reported no edge ${from} -> ${to}`);
    }
    const source = await readFile(path.join(packageRoot, from), "utf8");
    const script = from.endsWith(".astro")
      ? extractAstroScript(source)
      : source;
    const loader = from.endsWith("x") ? "tsx" : "ts";
    const loaded = new Set(
      new Bun.Transpiler({ loader })
        .scanImports(script)
        .map((found) => found.path),
    );
    return edges.some(
      ({ module }) => loaded.has(module) || namesInBraces(script, module),
    );
  };
  const kept: typeof violations = [];
  for (const violation of violations) {
    if (
      !exemptRules.has(violation.rule.name) ||
      (await loads(violation.from, violation.to))
    ) {
      kept.push(violation);
    }
  }
  return {
    ...report.summary,
    violations: kept,
    error: report.summary.error - (violations.length - kept.length),
  };
}
