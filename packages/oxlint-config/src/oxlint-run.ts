#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lintAstroFiles, type LintAstroResult } from "./astro-lint.js";
import { spawnOxlintProcess } from "./astro-shadow.js";
import {
  applySuppressions,
  loadSuppressions,
  type LintDiagnostic,
  type SuppressionsMap,
} from "./suppressions.js";
import { checkZodTypes } from "./zod-types.js";

const localRequire = createRequire(import.meta.url);
const ZOD_RULE_NAME = "custom-rules/no-redundant-zod-parse";

type ParsedArgs = {
  oxlintArgs: string[];
  targets: string[];
  explicitConfig?: string;
  maxWarnings?: number;
  runZodCheck: boolean;
  runAstroCheck: boolean;
};

function parseMaxWarnings(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const oxlintArgs: string[] = [];
  const targets: string[] = [];
  let explicitConfig: string | undefined;
  let maxWarnings: number | undefined;
  let runZodCheck = true;
  let runAstroCheck = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--no-zod-check") {
      runZodCheck = false;
      continue;
    }

    if (arg === "--no-astro-check") {
      runAstroCheck = false;
      continue;
    }

    if (
      arg === "--help" ||
      arg === "-h" ||
      arg === "--version" ||
      arg === "-V" ||
      arg === "--rules" ||
      arg.startsWith("--debug")
    ) {
      runZodCheck = false;
      runAstroCheck = false;
    }

    if (arg.startsWith("--max-warnings=")) {
      maxWarnings = parseMaxWarnings(arg.slice("--max-warnings=".length));
    } else if (arg.startsWith("--config=")) {
      explicitConfig = arg.slice("--config=".length);
    }

    oxlintArgs.push(arg);

    if (arg.startsWith("-")) {
      if (
        arg === "-c" ||
        arg === "--config" ||
        arg === "--tsconfig" ||
        arg === "-f" ||
        arg === "--format" ||
        arg === "--max-warnings"
      ) {
        const next = argv[i + 1];
        if (next !== undefined) {
          oxlintArgs.push(next);
          if (arg === "-c" || arg === "--config") {
            explicitConfig = next;
          } else if (arg === "--max-warnings") {
            maxWarnings = parseMaxWarnings(next);
          }
          i += 1;
        }
      }
      continue;
    }

    targets.push(arg);
  }

  return {
    oxlintArgs,
    targets: targets.length > 0 ? targets : ["."],
    ...(explicitConfig === undefined ? {} : { explicitConfig }),
    ...(maxWarnings === undefined ? {} : { maxWarnings }),
    runZodCheck,
    runAstroCheck,
  };
}

function resolveOxlintPaths(): {
  oxlintJsBin: string;
  oxlintConfigBinDir: string;
} {
  const oxlintPkgPath = localRequire.resolve("oxlint/package.json");
  const oxlintDir = path.dirname(oxlintPkgPath);
  const oxlintJsBin = path.join(oxlintDir, "bin", "oxlint");

  const selfFile = realpathSync(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(path.dirname(selfFile), "..");
  const oxlintConfigBinDir = path.join(pkgRoot, "node_modules", ".bin");

  return { oxlintJsBin, oxlintConfigBinDir };
}

async function spawnOxlint(
  oxlintJsBin: string,
  oxlintConfigBinDir: string,
  args: readonly string[],
  cwd: string,
): Promise<number> {
  const result = await spawnOxlintProcess(
    oxlintJsBin,
    oxlintConfigBinDir,
    args,
    cwd,
    false,
  );
  return result.exitCode;
}

function filterZodSuppressions(all: SuppressionsMap): SuppressionsMap {
  const filtered: SuppressionsMap = {};
  for (const [file, rules] of Object.entries(all)) {
    const entry = rules[ZOD_RULE_NAME];
    if (entry !== undefined) {
      filtered[file] = { [ZOD_RULE_NAME]: entry };
    }
  }
  return filtered;
}

function formatDiagnostics(diagnostics: readonly LintDiagnostic[]): string {
  return diagnostics
    .map(
      (diag) =>
        `${diag.filename}:${String(diag.line)}:${String(diag.column)}  ${diag.severity}  ${diag.message}  (${diag.code ?? "oxlint"})`,
    )
    .join("\n");
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const parsed = parseArgs(process.argv.slice(2));
  const { oxlintJsBin, oxlintConfigBinDir } = resolveOxlintPaths();

  // Spawn Oxlint immediately before any local file scans or lazy TypeScript load.
  const oxlintPromise = spawnOxlint(
    oxlintJsBin,
    oxlintConfigBinDir,
    parsed.oxlintArgs,
    cwd,
  );

  // Run full type-aware `.astro` linting in parallel whenever `.astro` files exist in targets.
  const astroPromise: Promise<LintAstroResult> = parsed.runAstroCheck
    ? lintAstroFiles({
        cwd,
        targets: parsed.targets,
        oxlintJsBin,
        oxlintConfigBinDir,
        ...(parsed.explicitConfig === undefined
          ? {}
          : { explicitConfig: parsed.explicitConfig }),
        runZodCheck: parsed.runZodCheck,
      })
    : Promise.resolve({ diagnostics: [], errorCount: 0, warningCount: 0 });

  const zodPromise = parsed.runZodCheck
    ? checkZodTypes({ cwd, targets: parsed.targets })
    : Promise.resolve<LintDiagnostic[]>([]);

  const [oxlintExitCode, astroResult, zodDiagnostics] = await Promise.all([
    oxlintPromise,
    astroPromise,
    zodPromise,
  ]);

  if (astroResult.diagnostics.length > 0) {
    process.stderr.write(`${formatDiagnostics(astroResult.diagnostics)}\n`);
  }

  let zodErrorCount = 0;
  if (zodDiagnostics.length > 0) {
    const suppressionsPath = path.join(cwd, "oxlint-suppressions.json");
    const zodSuppressions = existsSync(suppressionsPath)
      ? filterZodSuppressions(loadSuppressions(suppressionsPath))
      : {};
    const applied = applySuppressions(
      zodDiagnostics,
      zodSuppressions,
      cwd,
      parsed.targets,
    );
    zodErrorCount = applied.activeDiagnostics.length;
    if (zodErrorCount > 0) {
      process.stderr.write(`${formatDiagnostics(applied.activeDiagnostics)}\n`);
    }
  }

  const astroExceedsMaxWarnings =
    parsed.maxWarnings !== undefined &&
    astroResult.warningCount > parsed.maxWarnings;

  if (oxlintExitCode !== 0) {
    process.exit(oxlintExitCode);
  }
  if (astroResult.errorCount > 0 || astroExceedsMaxWarnings) {
    process.exit(1);
  }
  if (zodErrorCount > 0) {
    process.exit(1);
  }
  process.exit(0);
}

try {
  await main();
} catch (error: unknown) {
  process.stderr.write(`oxlint-run fatal error: ${String(error)}\n`);
  process.exit(1);
}
