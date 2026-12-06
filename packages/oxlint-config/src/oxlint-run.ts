#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applySuppressions,
  loadSuppressions,
  type LintDiagnostic,
  type SuppressionsMap,
} from "./suppressions.js";
import { checkZodTypes } from "./zod-types.js";

const localRequire = createRequire(import.meta.url);
const ZOD_RULE_NAME = "custom-rules/no-redundant-zod-parse";
const ASTRO_IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".astro",
  ".cache",
  "generated",
]);

type ParsedArgs = {
  oxlintArgs: string[];
  targets: string[];
  runZodCheck: boolean;
  runAstroCheck: boolean;
  hasFix: boolean;
};

function parseArgs(argv: readonly string[]): ParsedArgs {
  const oxlintArgs: string[] = [];
  const targets: string[] = [];
  let runZodCheck = true;
  let runAstroCheck = true;
  let hasFix = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--no-zod-check") {
      runZodCheck = false;
      continue;
    }

    if (arg === "--fix") {
      hasFix = true;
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
    runZodCheck,
    runAstroCheck,
    hasFix,
  };
}

function findAstroFiles(cwd: string): string[] {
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
  walk(cwd);
  return results;
}

function resolveOxlintPaths(): {
  oxlintJsBin: string;
  oxlintConfigBinDir: string;
  eslintJsBin: string;
} {
  const oxlintPkgPath = localRequire.resolve("oxlint/package.json");
  const oxlintDir = path.dirname(oxlintPkgPath);
  const oxlintJsBin = path.join(oxlintDir, "bin", "oxlint");

  const eslintPkgPath = localRequire.resolve("eslint/package.json");
  const eslintDir = path.dirname(eslintPkgPath);
  const eslintJsBin = path.join(eslintDir, "bin", "eslint.js");

  const selfFile = realpathSync(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(path.dirname(selfFile), "..");
  const oxlintConfigBinDir = path.join(pkgRoot, "node_modules", ".bin");

  return { oxlintJsBin, oxlintConfigBinDir, eslintJsBin };
}

function spawnOxlint(
  oxlintJsBin: string,
  oxlintConfigBinDir: string,
  args: readonly string[],
  cwd: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const currentPath = process.env["PATH"] ?? "";
    const env = {
      ...process.env,
      PATH: `${oxlintConfigBinDir}${path.delimiter}${currentPath}`,
    };

    const child = spawn(process.execPath, [oxlintJsBin, ...args], {
      cwd,
      env,
      stdio: "inherit",
    });

    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
}

function spawnAstroEslint(
  eslintJsBin: string,
  cwd: string,
  astroFiles: readonly string[],
  hasFix: boolean,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const args = [
      eslintJsBin,
      "--config",
      "eslint.config.astro.ts",
      "--no-warn-ignored",
      ...(hasFix ? ["--fix"] : []),
      ...astroFiles,
    ];
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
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

function formatZodDiagnostics(diagnostics: readonly LintDiagnostic[]): string {
  return diagnostics
    .map(
      (diag) =>
        `${diag.filename}:${String(diag.line)}:${String(diag.column)}  error  ${diag.message}  (${diag.code ?? ZOD_RULE_NAME})`,
    )
    .join("\n");
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const parsed = parseArgs(process.argv.slice(2));
  const { oxlintJsBin, oxlintConfigBinDir, eslintJsBin } = resolveOxlintPaths();

  // Spawn Oxlint immediately before any local file scans or lazy TypeScript load.
  const oxlintPromise = spawnOxlint(
    oxlintJsBin,
    oxlintConfigBinDir,
    parsed.oxlintArgs,
    cwd,
  );

  // If the workspace opts into `.astro` linting via `eslint.config.astro.ts`
  // AND actually contains `.astro` files, run untyped ESLint in parallel.
  let astroPromise: Promise<number> = Promise.resolve(0);
  if (
    parsed.runAstroCheck &&
    existsSync(path.join(cwd, "eslint.config.astro.ts"))
  ) {
    const astroFiles = findAstroFiles(cwd);
    if (astroFiles.length > 0) {
      astroPromise = spawnAstroEslint(
        eslintJsBin,
        cwd,
        astroFiles,
        parsed.hasFix,
      );
    }
  }

  const zodPromise = parsed.runZodCheck
    ? checkZodTypes({ cwd, targets: parsed.targets })
    : Promise.resolve<LintDiagnostic[]>([]);

  const [oxlintExitCode, astroExitCode, zodDiagnostics] = await Promise.all([
    oxlintPromise,
    astroPromise,
    zodPromise,
  ]);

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
      process.stderr.write(
        `${formatZodDiagnostics(applied.activeDiagnostics)}\n`,
      );
    }
  }

  if (oxlintExitCode !== 0) {
    process.exit(oxlintExitCode);
  }
  if (astroExitCode !== 0) {
    process.exit(astroExitCode);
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
