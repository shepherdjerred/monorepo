import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { convertToTsx, ExtractedScriptType } from "@astrojs/astro2tsx";
import ts from "typescript";
import {
  buildLineStarts,
  collectCompileDiagnostics,
  parseOxlintJsonDiagnostics,
  remapOxlintDiagnostics,
  remapZodDiagnostics,
  type EmittedEntry,
  type OxlintJsonDiagnostic,
} from "./astro-remap.js";
import {
  createShadowOxlintConfig,
  createShadowTsconfig,
  resolveWorkspaceConfigPath,
  runAstroTemplateEslint,
  spawnOxlintProcess,
} from "./astro-shadow.js";
import {
  applySuppressions,
  loadSuppressions,
  normalizeRelativePath,
  type LintDiagnostic,
  type SuppressionsMap,
} from "./suppressions.js";
import { checkZodTypes } from "./zod-types.js";

const ASTRO_IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".astro",
  ".cache",
  "generated",
  "architecture-fixtures",
  "storybook-static",
  "playwright-report",
  "test-results",
]);

const LINTABLE_SCRIPT_TYPES = new Set<string>([
  ExtractedScriptType.ProcessedModule,
  ExtractedScriptType.Module,
  ExtractedScriptType.Inline,
]);

export type LintAstroOptions = {
  cwd: string;
  targets: readonly string[];
  oxlintJsBin: string;
  oxlintConfigBinDir: string;
  explicitConfig?: string;
  runZodCheck: boolean;
};

export type LintAstroResult = {
  diagnostics: LintDiagnostic[];
  errorCount: number;
  warningCount: number;
};

/**
 * Find `.astro` files within the given targets, skipping ignored build/cache dirs.
 */
export function findAstroFilesInTargets(
  cwd: string,
  targets: readonly string[],
): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ASTRO_IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".astro")) {
        results.push(full);
      }
    }
  }

  for (const target of targets) {
    const absTarget = path.resolve(cwd, target);
    if (!existsSync(absTarget)) {
      continue;
    }
    try {
      const stat = statSync(absTarget);
      if (stat.isDirectory()) {
        walk(absTarget);
      } else if (stat.isFile() && absTarget.endsWith(".astro")) {
        results.push(absTarget);
      }
    } catch {
      continue;
    }
  }

  return [...new Set(results)].sort((a, b) => a.localeCompare(b));
}

type ExtractedDefineVars = {
  expression: string;
  identifiers: string[];
};

const VALID_IDENTIFIER =
  /^[$_\p{ID_Start}][$\u{200C}\u{200D}\p{ID_Continue}]*$/u;

/**
 * Extract the expression and top-level object-literal property names from a
 * `<script ... define:vars={{ ... }}>` opening tag immediately preceding
 * `scriptStartOffset`.
 */
function extractScriptDefineVars(
  origText: string,
  scriptStartOffset: number,
): ExtractedDefineVars | null {
  const openTagStart = origText.lastIndexOf("<script", scriptStartOffset);
  if (openTagStart === -1) {
    return null;
  }
  const openTag = origText.slice(openTagStart, scriptStartOffset);
  const attrMatch = /\bdefine:vars\s*=\s*\{/u.exec(openTag);
  if (attrMatch === null) {
    return null;
  }
  const exprStart = attrMatch.index + attrMatch[0].length;
  let depth = 1;
  let i = exprStart;
  let quote: string | null = null;
  while (i < openTag.length && depth > 0) {
    const ch = openTag[i];
    if (quote === null) {
      switch (ch) {
        case '"':
        case "'":
        case "`": {
          quote = ch;
          break;
        }
        case "{": {
          depth += 1;
          break;
        }
        case "}": {
          depth -= 1;
          break;
        }
        // No default
      }
    } else {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
    }
    i += 1;
  }
  if (depth !== 0) {
    return null;
  }
  const expression = openTag.slice(exprStart, i - 1).trim();
  if (expression.length === 0) {
    return null;
  }

  const sf = ts.createSourceFile(
    "define-vars.ts",
    `const __v = (${expression});`,
    ts.ScriptTarget.Latest,
    true,
  );
  const identifiers: string[] = [];
  const stmt = sf.statements[0];
  if (stmt !== undefined && ts.isVariableStatement(stmt)) {
    const init = stmt.declarationList.declarations[0]?.initializer;
    const unwrapped =
      init !== undefined && ts.isParenthesizedExpression(init)
        ? init.expression
        : init;
    if (unwrapped !== undefined && ts.isObjectLiteralExpression(unwrapped)) {
      for (const prop of unwrapped.properties) {
        if (
          (ts.isPropertyAssignment(prop) ||
            ts.isShorthandPropertyAssignment(prop)) &&
          prop.name !== undefined
        ) {
          const name = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : null;
          if (name !== null && VALID_IDENTIFIER.test(name)) {
            identifiers.push(name);
          }
        }
      }
    }
  }
  if (identifiers.length === 0) {
    return null;
  }
  return { expression, identifiers };
}

function filterAstroSuppressions(
  all: SuppressionsMap,
  astroRelPaths: ReadonlySet<string>,
): SuppressionsMap {
  const filtered: SuppressionsMap = {};
  for (const [file, rules] of Object.entries(all)) {
    if (astroRelPaths.has(file)) {
      filtered[file] = rules;
    }
  }
  return filtered;
}

/**
 * Run full type-aware Oxlint + native Rust `jsx-a11y` + typed Zod checks +
 * internal 2-rule `eslint-plugin-astro` across `.astro` files in `targets`.
 */
export async function lintAstroFiles(
  options: LintAstroOptions,
): Promise<LintAstroResult> {
  const {
    cwd,
    targets,
    oxlintJsBin,
    oxlintConfigBinDir,
    explicitConfig,
    runZodCheck,
  } = options;

  const astroFiles = findAstroFilesInTargets(cwd, targets);
  if (astroFiles.length === 0) {
    return { diagnostics: [], errorCount: 0, warningCount: 0 };
  }

  const shadowRoot = path.join(cwd, ".cache");
  const shadowDir = path.join(
    shadowRoot,
    `oxlint-astro-${String(process.pid)}-${randomBytes(4).toString("hex")}`,
  );
  mkdirSync(shadowDir, { recursive: true });

  const cleanup = (): void => {
    try {
      rmSync(shadowDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  };
  const onSignal = (): void => {
    cleanup();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const entryMap = new Map<string, EmittedEntry>();
    const emittedAbsFiles: string[] = [];
    const compileDiagnostics: LintDiagnostic[] = [];
    const astroRelPaths = new Set<string>();

    for (const absAstro of astroFiles) {
      const origRelPath = normalizeRelativePath(cwd, absAstro);
      astroRelPaths.add(origRelPath);
      const origText = readFileSync(absAstro, "utf8");
      const origLines = origText.split("\n");
      const origLineStarts = buildLineStarts(origText);

      const converted = convertToTsx(origText, {
        filename: absAstro,
        ambientTypes: true,
      });
      compileDiagnostics.push(
        ...collectCompileDiagnostics(origRelPath, origLineStarts, converted),
      );

      const absVirtualComponent = path.join(shadowDir, `${origRelPath}.tsx`);
      mkdirSync(path.dirname(absVirtualComponent), { recursive: true });

      const defineVarsExports: string[] = [];
      let scriptIndex = 0;
      const componentBasename = path.basename(absVirtualComponent);
      for (const script of converted.scripts) {
        if (
          !LINTABLE_SCRIPT_TYPES.has(script.type) ||
          script.content.trim().length === 0
        ) {
          continue;
        }
        const absVirtualScript = path.join(
          shadowDir,
          `${origRelPath}.__script_${String(scriptIndex)}.ts`,
        );
        const defineVars = extractScriptDefineVars(
          origText,
          script.position.start,
        );
        let preamble = "";
        if (defineVars !== null) {
          const helperName = `__oxlintAstroDefineVars_${String(scriptIndex)}`;
          defineVarsExports.push(
            `export function ${helperName}() { return (${defineVars.expression}); }`,
          );
          const decls = defineVars.identifiers.map(
            (id) =>
              `declare const ${id}: ReturnType<typeof ${helperName}>[${JSON.stringify(id)}];`,
          );
          preamble = `import type { ${helperName} } from "./${componentBasename}";\n${decls.join("\n")}\n`;
        }
        scriptIndex += 1;
        const virtualScriptText = `${preamble}${script.content}`;
        writeFileSync(absVirtualScript, virtualScriptText, "utf8");
        emittedAbsFiles.push(absVirtualScript);
        entryMap.set(absVirtualScript, {
          kind: "script",
          absVirtualPath: absVirtualScript,
          origRelPath,
          origLines,
          origLineStarts,
          scriptStartOffset: script.position.start,
          preambleLength: preamble.length,
          virtualText: virtualScriptText,
          virtualLineStarts: buildLineStarts(virtualScriptText),
        });
      }

      const virtualComponentText =
        defineVarsExports.length > 0
          ? `${converted.code}\n${defineVarsExports.join("\n")}\n`
          : converted.code;
      writeFileSync(absVirtualComponent, virtualComponentText, "utf8");
      emittedAbsFiles.push(absVirtualComponent);
      entryMap.set(absVirtualComponent, {
        kind: "component",
        absVirtualPath: absVirtualComponent,
        origRelPath,
        origLines,
        origLineStarts,
        virtualText: virtualComponentText,
        virtualLineStarts: buildLineStarts(virtualComponentText),
        converted,
      });
    }

    const workspaceConfigPath = resolveWorkspaceConfigPath(cwd, explicitConfig);
    const shadowTsconfig = await createShadowTsconfig(
      cwd,
      shadowDir,
      emittedAbsFiles,
    );
    const shadowOxlintConfig = createShadowOxlintConfig(
      shadowDir,
      workspaceConfigPath,
    );

    const [oxlintRes, templateEslintDiags, rawZodDiags] = await Promise.all([
      spawnOxlintProcess(
        oxlintJsBin,
        oxlintConfigBinDir,
        [
          "--type-aware",
          "--tsconfig",
          shadowTsconfig,
          "-c",
          shadowOxlintConfig,
          "-f",
          "json",
          ...emittedAbsFiles,
        ],
        cwd,
        "capture",
      ),
      runAstroTemplateEslint(astroFiles, cwd),
      runZodCheck
        ? checkZodTypes({
            cwd,
            tsconfigPath: shadowTsconfig,
            explicitFiles: emittedAbsFiles,
          })
        : Promise.resolve<LintDiagnostic[]>([]),
    ]);

    let parsedDiagnostics: OxlintJsonDiagnostic[] = [];
    if (oxlintRes.stdout.trim().length > 0) {
      try {
        const rawJson: unknown = JSON.parse(oxlintRes.stdout);
        parsedDiagnostics = parseOxlintJsonDiagnostics(rawJson);
      } catch {
        throw new Error(
          `Failed to parse Oxlint JSON output for .astro files (exit ${String(oxlintRes.exitCode)}): ${oxlintRes.stderr || oxlintRes.stdout.slice(0, 500)}`,
        );
      }
    } else if (oxlintRes.exitCode !== 0 && oxlintRes.stderr.trim().length > 0) {
      throw new Error(
        `Oxlint failed on .astro files (exit ${String(oxlintRes.exitCode)}): ${oxlintRes.stderr.trim()}`,
      );
    }

    const allDiagnostics: LintDiagnostic[] = [
      ...compileDiagnostics,
      ...remapOxlintDiagnostics(parsedDiagnostics, cwd, entryMap),
      ...remapZodDiagnostics(rawZodDiags, cwd, entryMap),
      ...templateEslintDiags,
    ];

    const suppressionsPath = path.join(cwd, "oxlint-suppressions.json");
    const astroSuppressions = existsSync(suppressionsPath)
      ? filterAstroSuppressions(
          loadSuppressions(suppressionsPath),
          astroRelPaths,
        )
      : {};
    const applied = applySuppressions(
      allDiagnostics,
      astroSuppressions,
      cwd,
      targets,
    );

    let errorCount = 0;
    let warningCount = 0;
    for (const diag of applied.activeDiagnostics) {
      if (diag.severity === "error") {
        errorCount += 1;
      } else {
        warningCount += 1;
      }
    }

    return {
      diagnostics: applied.activeDiagnostics,
      errorCount,
      warningCount,
    };
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanup();
  }
}
