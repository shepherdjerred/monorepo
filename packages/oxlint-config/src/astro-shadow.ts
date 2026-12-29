import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  parseOxlintJsonDiagnostics,
  type OxlintJsonDiagnostic,
} from "./astro-remap.js";
import { astroJsxA11yRules } from "./configs/accessibility.js";
import { normalizeRelativePath, type LintDiagnostic } from "./suppressions.js";

const localRequire = createRequire(import.meta.url);

export type SpawnOxlintResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type SpawnOxlintMode = "inherit" | "capture" | "tee";

export type SpawnOxlintOptions = {
  oxlintJsBin: string;
  oxlintConfigBinDir: string;
  args: readonly string[];
  cwd: string;
  mode: SpawnOxlintMode;
};

function resolveTsgolintBinary(): string {
  const tsgolintRequire = createRequire(
    localRequire.resolve("oxlint-tsgolint/package.json"),
  );
  const executable = process.platform === "win32" ? "tsgolint.exe" : "tsgolint";
  return tsgolintRequire.resolve(
    `@oxlint-tsgolint/${process.platform}-${process.arch}/${executable}`,
  );
}

export function spawnOxlintProcess(
  options: SpawnOxlintOptions,
): Promise<SpawnOxlintResult> {
  const { oxlintJsBin, oxlintConfigBinDir, args, cwd, mode } = options;
  return new Promise((resolve, reject) => {
    const currentPath = process.env["PATH"] ?? "";
    const env = {
      ...process.env,
      PATH: `${oxlintConfigBinDir}${path.delimiter}${currentPath}`,
      // Installing tsrs for type checking can change Oxlint's auto-discovered backend.
      OXLINT_TSGOLINT_PATH:
        process.env["OXLINT_TSGOLINT_PATH"] ?? resolveTsgolintBinary(),
    };

    const child = spawn(process.execPath, [oxlintJsBin, ...args], {
      cwd,
      env,
      stdio: mode === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    if (mode !== "inherit") {
      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
        if (mode === "tee") {
          process.stdout.write(chunk);
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
        if (mode === "tee") {
          process.stderr.write(chunk);
        }
      });
    }
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout:
          mode === "inherit"
            ? ""
            : Buffer.concat(stdoutChunks).toString("utf8"),
        stderr:
          mode === "inherit"
            ? ""
            : Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export function resolveWorkspaceConfigPath(
  cwd: string,
  explicitConfig: string | undefined,
): string | null {
  if (explicitConfig !== undefined) {
    const resolved = path.resolve(cwd, explicitConfig);
    return existsSync(resolved) ? resolved : null;
  }
  for (const name of [
    "oxlint.config.ts",
    "oxlint.config.mjs",
    "oxlint.config.js",
    ".oxlintrc.json",
  ]) {
    const candidate = path.join(cwd, name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function createShadowTsconfig(
  cwd: string,
  shadowDir: string,
  emittedAbsFiles: readonly string[],
): Promise<string> {
  const workspaceTsconfig = path.join(cwd, "tsconfig.json");
  const hasWorkspaceTsconfig = existsSync(workspaceTsconfig);

  let rewrittenPaths: Record<string, string[]> | undefined;
  let workspaceFiles: string[] = [];
  let workspaceInclude: string[] | undefined;
  let workspaceExclude: string[] = [];

  if (hasWorkspaceTsconfig) {
    const tsModule = await import("typescript");
    const ts = tsModule.default;
    const read = ts.readConfigFile(workspaceTsconfig, (filePath) =>
      ts.sys.readFile(filePath),
    );
    const rawConfig: unknown = read.config;
    const configMap =
      typeof rawConfig === "object" &&
      rawConfig !== null &&
      !Array.isArray(rawConfig)
        ? new Map<string, unknown>(Object.entries(rawConfig))
        : undefined;
    const compilerOptions = configMap?.get("compilerOptions");
    const pathsField =
      typeof compilerOptions === "object" &&
      compilerOptions !== null &&
      !Array.isArray(compilerOptions)
        ? new Map<string, unknown>(Object.entries(compilerOptions)).get("paths")
        : undefined;
    if (
      typeof pathsField === "object" &&
      pathsField !== null &&
      !Array.isArray(pathsField)
    ) {
      rewrittenPaths = {};
      for (const [alias, targets] of new Map<string, unknown>(
        Object.entries(pathsField),
      )) {
        if (Array.isArray(targets)) {
          rewrittenPaths[alias] = targets.flatMap((target) =>
            typeof target === "string"
              ? [path.isAbsolute(target) ? target : path.resolve(cwd, target)]
              : [],
          );
        }
      }
    }
    const resolveStringList = (value: unknown): string[] | undefined => {
      if (!Array.isArray(value)) {
        return undefined;
      }
      return value.flatMap((entry) =>
        typeof entry === "string"
          ? [path.isAbsolute(entry) ? entry : path.resolve(cwd, entry)]
          : [],
      );
    };
    workspaceFiles = resolveStringList(configMap?.get("files")) ?? [];
    workspaceInclude = resolveStringList(configMap?.get("include"));
    workspaceExclude = resolveStringList(configMap?.get("exclude")) ?? [];
  }

  const includeSet = new Set<string>(workspaceInclude);
  const astroTypes = path.join(cwd, ".astro", "types.d.ts");
  if (existsSync(astroTypes)) {
    includeSet.add(astroTypes);
  }
  const envDts = path.join(cwd, "src", "env.d.ts");
  if (existsSync(envDts)) {
    includeSet.add(envDts);
  }
  if (workspaceInclude === undefined) {
    includeSet.add(path.join(cwd, "**", "*"));
  }

  const excludeSet = new Set<string>([
    ...workspaceExclude,
    path.join(cwd, "dist"),
    path.join(cwd, "node_modules"),
    path.join(cwd, ".cache"),
    path.join(cwd, "architecture-fixtures"),
  ]);

  const shadowTsconfig: Record<string, unknown> = {
    ...(hasWorkspaceTsconfig ? { extends: workspaceTsconfig } : {}),
    compilerOptions: {
      rootDirs: [cwd, shadowDir],
      noEmit: true,
      allowImportingTsExtensions: true,
      ...(rewrittenPaths === undefined ? {} : { paths: rewrittenPaths }),
    },
    files: [...new Set([...workspaceFiles, ...emittedAbsFiles])],
    include: [...includeSet],
    exclude: [...excludeSet],
  };

  const outPath = path.join(shadowDir, "tsconfig.json");
  writeFileSync(
    outPath,
    `${JSON.stringify(shadowTsconfig, null, 2)}\n`,
    "utf8",
  );
  return outPath;
}

export function createShadowOxlintConfig(
  shadowDir: string,
  workspaceConfigPath: string | null,
): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const indexImportUrl = pathToFileURL(path.join(selfDir, "index.js")).href;

  const baseLoadCode =
    workspaceConfigPath === null
      ? `import { recommended } from ${JSON.stringify(indexImportUrl)};\nconst baseConfig = recommended({ accessibility: true });`
      : workspaceConfigPath.endsWith(".json")
        ? `import baseConfig from ${JSON.stringify(pathToFileURL(workspaceConfigPath).href)} with { type: "json" };`
        : `import baseConfig from ${JSON.stringify(pathToFileURL(workspaceConfigPath).href)};`;

  const configSource = `${baseLoadCode}
const astroJsxA11yRules = ${JSON.stringify(astroJsxA11yRules, null, 2)};

function stripReactRules(rules) {
  if (!rules) {
    return rules;
  }
  const out = {};
  for (const [key, value] of Object.entries(rules)) {
    if (!key.startsWith("react/")) {
      out[key] = value;
    }
  }
  return out;
}

function stripReactFromOverride(override) {
  const plugins = Array.isArray(override.plugins)
    ? override.plugins.filter((p) => p !== "react")
    : undefined;
  return {
    ...override,
    ...(plugins === undefined ? {} : { plugins }),
    rules: stripReactRules(override.rules),
  };
}

const filteredIgnores = (baseConfig.ignorePatterns ?? []).filter(
  (pattern) =>
    pattern !== "**/*.astro" &&
    pattern !== "**/.cache/**/*" &&
    pattern !== "**/.cache/**",
);

const basePlugins = Array.isArray(baseConfig.plugins)
  ? baseConfig.plugins.filter((p) => p !== "react")
  : undefined;

const baseOverrides = (baseConfig.overrides ?? []).map(stripReactFromOverride);

export default {
  ...baseConfig,
  ...(basePlugins === undefined ? {} : { plugins: basePlugins }),
  rules: stripReactRules(baseConfig.rules),
  ignorePatterns: [...filteredIgnores, "**/node_modules/**/*"],
  overrides: [
    ...baseOverrides,
    {
      files: ["**/*.astro.tsx"],
      plugins: ["jsx-a11y"],
      rules: {
        ...astroJsxA11yRules,
        "unicorn/filename-case": "off",
        "custom-rules/no-re-exports": "off",
      },
    },
    {
      files: ["**/*.astro.__script_*.ts"],
      rules: {
        "unicorn/filename-case": "off",
        "custom-rules/prefer-bun-apis": "off",
      },
    },
  ],
};
`;

  // Use a non-default filename so a parallel native `oxlint .` pass walking
  // the workspace never auto-discovers this shadow config as a nested
  // `oxlint.config.ts` (which rejects `options.typeAware` outside the root).
  const outPath = path.join(shadowDir, "shadow.oxlint.ts");
  writeFileSync(outPath, configSource, "utf8");
  return outPath;
}

/**
 * Programmatic 2-rule `eslint-plugin-astro` pass (Option B) for the two
 * template-only Astro rules without native equivalents:
 * - `astro/no-conflict-set-directives`
 * - `astro/no-unused-define-vars-in-style`
 */
export async function runAstroTemplateEslint(
  astroFiles: readonly string[],
  cwd: string,
): Promise<LintDiagnostic[]> {
  if (astroFiles.length === 0) {
    return [];
  }

  const [{ ESLint }, astroPluginModule] = await Promise.all([
    import("eslint"),
    import("eslint-plugin-astro"),
  ]);
  const astroPlugin = astroPluginModule.default;
  const flatBase = astroPlugin.configs["flat/base"];
  const tsParserPath = localRequire.resolve("@typescript-eslint/parser");

  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: [
      ...flatBase,
      {
        files: ["**/*.astro"],
        plugins: {
          astro: astroPlugin,
        },
        languageOptions: {
          parserOptions: {
            parser: tsParserPath,
            extraFileExtensions: [".astro"],
          },
        },
        rules: {
          "astro/no-conflict-set-directives": "error",
          "astro/no-unused-define-vars-in-style": "error",
        },
      },
    ],
  });

  const results = await eslint.lintFiles([...astroFiles]);
  const diagnostics: LintDiagnostic[] = [];
  for (const result of results) {
    const relPath = normalizeRelativePath(cwd, result.filePath);
    for (const msg of result.messages) {
      if (msg.ruleId === null) {
        continue;
      }
      diagnostics.push({
        filename: relPath,
        line: msg.line,
        column: msg.column,
        severity: msg.severity === 2 ? "error" : "warning",
        code: msg.ruleId,
        message: msg.message,
      });
    }
  }
  return diagnostics;
}

/** Diagnostics from the shadow-project oxlint run over emitted `.astro` files. */
export function parseAstroOxlintOutput(
  res: SpawnOxlintResult,
): OxlintJsonDiagnostic[] {
  const stdout = res.stdout.trim();
  // oxlint prints this instead of JSON when the workspace config ignores every
  // .astro file found (for example a nested example app).
  if (stdout.startsWith("No files found to lint.")) return [];
  if (stdout.length === 0) {
    if (res.exitCode !== 0 && res.stderr.trim().length > 0) {
      throw new Error(
        `Oxlint failed on .astro files (exit ${String(res.exitCode)}): ${res.stderr.trim()}`,
      );
    }
    return [];
  }
  try {
    const rawJson: unknown = JSON.parse(res.stdout);
    return parseOxlintJsonDiagnostics(rawJson);
  } catch {
    throw new Error(
      `Failed to parse Oxlint JSON output for .astro files (exit ${String(res.exitCode)}): ${res.stderr || res.stdout.slice(0, 500)}`,
    );
  }
}
