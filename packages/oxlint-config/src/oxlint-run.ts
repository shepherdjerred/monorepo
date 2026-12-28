#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lintAstroFiles, type LintAstroResult } from "./astro-lint.js";
import {
  spawnOxlintProcess,
  type SpawnOxlintOptions,
  type SpawnOxlintResult,
} from "./astro-shadow.js";
import type { LintDiagnostic } from "./suppressions.js";
import { checkZodTypes } from "./zod-types.js";

const localRequire = createRequire(import.meta.url);

type ParsedArgs = {
  oxlintArgs: string[];
  targets: string[];
  explicitConfig?: string;
  ignorePatterns: string[];
  noIgnore: boolean;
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

const INFO_ONLY_FLAGS = new Set(["--help", "-h", "--version", "-V", "--rules"]);

const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "--tsconfig",
  "-f",
  "--format",
  "--max-warnings",
  "--ignore-pattern",
  "--ignore-path",
]);

type FlagParseState = {
  explicitConfig: string | undefined;
  maxWarnings: number | undefined;
  ignorePatterns: string[];
};

function applyFlagValue(
  flag: string,
  value: string,
  state: FlagParseState,
): void {
  switch (flag) {
    case "-c":
    case "--config": {
      state.explicitConfig = value;
      break;
    }
    case "--max-warnings": {
      state.maxWarnings = parseMaxWarnings(value);
      break;
    }
    case "--ignore-pattern": {
      state.ignorePatterns.push(value);
      break;
    }
    default: {
      break;
    }
  }
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const oxlintArgs: string[] = [];
  const targets: string[] = [];
  const state: FlagParseState = {
    explicitConfig: undefined,
    maxWarnings: undefined,
    ignorePatterns: [],
  };
  let noIgnore = false;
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
    if (INFO_ONLY_FLAGS.has(arg) || arg.startsWith("--debug")) {
      runZodCheck = false;
      runAstroCheck = false;
    }

    if (arg === "--no-ignore") {
      noIgnore = true;
    } else if (arg.includes("=")) {
      const eqIdx = arg.indexOf("=");
      applyFlagValue(arg.slice(0, eqIdx), arg.slice(eqIdx + 1), state);
    }

    oxlintArgs.push(arg);

    if (arg.startsWith("-")) {
      const next = argv[i + 1];
      if (next !== undefined && VALUE_FLAGS.has(arg)) {
        oxlintArgs.push(next);
        applyFlagValue(arg, next, state);
        i += 1;
      }
      continue;
    }

    targets.push(arg);
  }

  return {
    oxlintArgs,
    targets: targets.length > 0 ? targets : ["."],
    ...(state.explicitConfig === undefined
      ? {}
      : { explicitConfig: state.explicitConfig }),
    ignorePatterns: state.ignorePatterns,
    noIgnore,
    ...(state.maxWarnings === undefined
      ? {}
      : { maxWarnings: state.maxWarnings }),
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

function parseNativeWarningCount(output: string): number {
  const match = /\bFound\s+(\d+)\s+warnings?\b/u.exec(output);
  if (match?.[1] === undefined) {
    return 0;
  }
  const count = Number.parseInt(match[1], 10);
  return Number.isNaN(count) ? 0 : count;
}

function spawnOxlint(options: SpawnOxlintOptions): Promise<SpawnOxlintResult> {
  return spawnOxlintProcess(options);
}

function formatDiagnostics(diagnostics: readonly LintDiagnostic[]): string {
  return diagnostics
    .map(
      (diag) =>
        `${diag.filename}:${String(diag.line)}:${String(diag.column)}  ${diag.severity}  ${diag.message}  (${diag.code ?? "oxlint"})`,
    )
    .join("\n");
}

function runAstroCheckIfEnabled(
  cwd: string,
  parsed: ParsedArgs,
  oxlintJsBin: string,
  oxlintConfigBinDir: string,
): Promise<LintAstroResult> {
  if (!parsed.runAstroCheck) {
    return Promise.resolve({ diagnostics: [], errorCount: 0, warningCount: 0 });
  }
  return lintAstroFiles({
    cwd,
    targets: parsed.targets,
    oxlintJsBin,
    oxlintConfigBinDir,
    ...(parsed.explicitConfig === undefined
      ? {}
      : { explicitConfig: parsed.explicitConfig }),
    ignorePatterns: parsed.noIgnore ? [] : parsed.ignorePatterns,
    runZodCheck: parsed.runZodCheck,
  });
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const parsed = parseArgs(process.argv.slice(2));
  const { oxlintJsBin, oxlintConfigBinDir } = resolveOxlintPaths();

  const needsCombinedWarningCount =
    parsed.maxWarnings !== undefined &&
    parsed.maxWarnings > 0 &&
    parsed.runAstroCheck;

  // Spawn Oxlint immediately before any local file scans or lazy TypeScript load.
  const oxlintPromise = spawnOxlint({
    oxlintJsBin,
    oxlintConfigBinDir,
    args: parsed.oxlintArgs,
    cwd,
    mode: needsCombinedWarningCount ? "tee" : "inherit",
  });

  // Run full type-aware `.astro` linting in parallel whenever `.astro` files exist in targets.
  const astroPromise = runAstroCheckIfEnabled(
    cwd,
    parsed,
    oxlintJsBin,
    oxlintConfigBinDir,
  );

  const zodPromise = parsed.runZodCheck
    ? checkZodTypes({ cwd, targets: parsed.targets })
    : Promise.resolve<LintDiagnostic[]>([]);

  const [oxlintResult, astroResult, zodDiagnostics] = await Promise.all([
    oxlintPromise,
    astroPromise,
    zodPromise,
  ]);
  const oxlintExitCode = oxlintResult.exitCode;

  if (astroResult.diagnostics.length > 0) {
    process.stderr.write(`${formatDiagnostics(astroResult.diagnostics)}\n`);
  }

  const zodErrorCount = zodDiagnostics.length;
  if (zodErrorCount > 0) {
    process.stderr.write(`${formatDiagnostics(zodDiagnostics)}\n`);
  }

  const nativeWarningCount = needsCombinedWarningCount
    ? parseNativeWarningCount(`${oxlintResult.stdout}\n${oxlintResult.stderr}`)
    : 0;
  const totalWarningCount = nativeWarningCount + astroResult.warningCount;
  const exceedsMaxWarnings =
    parsed.maxWarnings !== undefined && totalWarningCount > parsed.maxWarnings;

  if (oxlintExitCode !== 0) {
    process.exit(oxlintExitCode);
  }
  if (exceedsMaxWarnings || astroResult.errorCount > 0) {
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
