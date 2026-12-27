import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

function sanitizeWorkspace(value: string): string {
  return value.replaceAll("@", "").replaceAll("/", "__");
}

const repositoryRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const DEFAULT_CONFIG_FILE = "stryker.config.json";
const DEFAULT_CONCURRENCY = 4;

const WorkspacePackageSchema = z.object({
  name: z.string().min(1),
});

const StrykerThresholdsSchema = z.object({
  high: z.number().min(0).max(100).optional(),
  low: z.number().min(0).max(100).optional(),
  break: z.number().min(0).max(100),
});

const StrykerVitestOptionsSchema = z
  .object({
    configFile: z.string().min(1).optional(),
    related: z.boolean().optional(),
  })
  .loose();

const WorkspaceStrykerConfigSchema = z
  .object({
    testRunner: z.enum(["vitest", "command"]).optional(),
    coverageAnalysis: z.enum(["off", "all", "perTest"]).optional(),
    mutate: z.array(z.string().min(1)).min(1),
    thresholds: StrykerThresholdsSchema,
    concurrency: z.number().int().positive().optional(),
    reporters: z.array(z.string().min(1)).min(1).optional(),
    vitest: StrykerVitestOptionsSchema.optional(),
    plugins: z.array(z.string().min(1)).optional(),
  })
  .loose();

export type WorkspaceStrykerConfig = z.infer<
  typeof WorkspaceStrykerConfigSchema
>;

export type ParsedMutationArgs = {
  readonly configFile: string;
};

export function parseMutationArgs(
  cliArgs: readonly string[],
): ParsedMutationArgs {
  let configFile: string | undefined;
  const unknown: string[] = [];

  for (let index = 0; index < cliArgs.length; index += 1) {
    const flag = cliArgs[index];
    const next = cliArgs[index + 1];
    if (flag === "--config" && next !== undefined && configFile === undefined) {
      configFile = next;
      index += 1;
    } else if (
      configFile === undefined &&
      flag?.startsWith("--config=") === true
    ) {
      const value = flag.slice("--config=".length);
      if (value === "") {
        unknown.push(flag);
      } else {
        configFile = value;
      }
    } else {
      unknown.push(flag ?? "");
    }
  }

  if (unknown.length > 0) {
    throw new Error(`Unknown arguments: ${unknown.join(", ")}`);
  }

  return { configFile: configFile ?? DEFAULT_CONFIG_FILE };
}

export function resolveMutationConcurrency(
  configuredConcurrency: number | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): number {
  if (configuredConcurrency !== undefined) return configuredConcurrency;
  const rawWorkerCap = environment["CI_VITEST_MAX_WORKERS"];
  if (rawWorkerCap === undefined || rawWorkerCap.trim() === "") {
    return DEFAULT_CONCURRENCY;
  }
  const parsed = Number(rawWorkerCap);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(
      `CI_VITEST_MAX_WORKERS must be a positive integer: ${rawWorkerCap}`,
    );
  }
  return parsed;
}

export function resolveStrykerPaths(): {
  readonly strykerBin: string;
  readonly vitestRunnerPlugin: string;
} {
  const corePackageJson = fileURLToPath(
    import.meta.resolve("@stryker-mutator/core/package.json"),
  );
  const vitestRunnerPackageJson = fileURLToPath(
    import.meta.resolve("@stryker-mutator/vitest-runner/package.json"),
  );
  return {
    strykerBin: path.join(path.dirname(corePackageJson), "bin", "stryker.js"),
    vitestRunnerPlugin: path.join(
      path.dirname(vitestRunnerPackageJson),
      "dist",
      "src",
      "index.js",
    ),
  };
}

export function buildEffectiveStrykerConfig(input: {
  readonly workspaceConfig: WorkspaceStrykerConfig;
  readonly workspaceDirectory: string;
  readonly repositoryRoot: string;
  readonly packageName: string;
  readonly vitestRunnerPlugin: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
}): {
  readonly effectiveConfig: Record<string, unknown>;
  readonly reportPath: string;
} {
  const testRunner = input.workspaceConfig.testRunner ?? "vitest";
  const reportPath = path.join(
    input.repositoryRoot,
    ".ci-reports",
    "mutation",
    `${sanitizeWorkspace(input.packageName)}.json`,
  );
  const concurrency = resolveMutationConcurrency(
    input.workspaceConfig.concurrency,
    input.environment,
  );
  const reporters = input.workspaceConfig.reporters ?? ["clear-text", "json"];

  const effectiveConfig: Record<string, unknown> = {
    ...input.workspaceConfig,
    testRunner,
    concurrency,
    reporters,
    jsonReporter: { fileName: reportPath },
  };

  if (testRunner === "vitest") {
    const configuredVitest = input.workspaceConfig.vitest;
    const vitestConfigFile =
      configuredVitest?.configFile === undefined
        ? path.join(input.repositoryRoot, "vitest.config.ts")
        : path.resolve(input.workspaceDirectory, configuredVitest.configFile);
    const existingPlugins = input.workspaceConfig.plugins ?? [];
    const plugins = existingPlugins.includes(input.vitestRunnerPlugin)
      ? existingPlugins
      : [...existingPlugins, input.vitestRunnerPlugin];
    effectiveConfig["plugins"] = plugins;
    effectiveConfig["coverageAnalysis"] =
      input.workspaceConfig.coverageAnalysis ?? "perTest";
    effectiveConfig["vitest"] = {
      ...configuredVitest,
      configFile: vitestConfigFile,
      related: configuredVitest?.related ?? true,
    };
  }

  return { effectiveConfig, reportPath };
}

export type MutationRunDependencies = {
  readonly repositoryRoot?: string | undefined;
  readonly workspaceDirectory?: string | undefined;
  readonly environment?:
    | Readonly<Record<string, string | undefined>>
    | undefined;
  readonly resolveNode?: (
    repoRoot: string,
    preinstalledNode: string | undefined,
  ) => Promise<string>;
  readonly resolvePaths?: () => {
    readonly strykerBin: string;
    readonly vitestRunnerPlugin: string;
  };
  readonly spawnProcess?: (
    command: readonly string[],
    options: {
      readonly cwd: string;
      readonly env: Readonly<Record<string, string | undefined>>;
    },
  ) => Promise<number>;
};

export async function runMutation(
  cliArgs: readonly string[],
  dependencies: MutationRunDependencies = {},
): Promise<number> {
  const { configFile } = parseMutationArgs(cliArgs);
  const repoRoot = dependencies.repositoryRoot ?? repositoryRoot;
  const workspaceDirectory = dependencies.workspaceDirectory ?? process.cwd();
  const environment = dependencies.environment ?? Bun.env;
  let { resolveNode, spawnProcess } = dependencies;
  if (resolveNode === undefined || spawnProcess === undefined) {
    const scriptKit =
      await import("@shepherdjerred/script-kit/run-temporal-node.ts");
    resolveNode ??= scriptKit.resolveVerifiedNode;
    spawnProcess ??= scriptKit.spawnManagedProcessGroup;
  }
  const resolvePaths = dependencies.resolvePaths ?? resolveStrykerPaths;

  const packageJsonPath = path.join(workspaceDirectory, "package.json");
  const packageJson = WorkspacePackageSchema.parse(
    await Bun.file(packageJsonPath).json(),
  );

  const configPath = path.resolve(workspaceDirectory, configFile);
  const workspaceConfig = WorkspaceStrykerConfigSchema.parse(
    await Bun.file(configPath).json(),
  );

  const { strykerBin, vitestRunnerPlugin } = resolvePaths();
  const { effectiveConfig, reportPath } = buildEffectiveStrykerConfig({
    workspaceConfig,
    workspaceDirectory,
    repositoryRoot: repoRoot,
    packageName: packageJson.name,
    vitestRunnerPlugin,
    environment,
  });

  await mkdir(path.dirname(reportPath), { recursive: true });
  const nodeBin = await resolveNode(
    repoRoot,
    environment["CI_PREINSTALLED_NODE"],
  );

  const scratchDirectory = await mkdtemp(
    path.join(tmpdir(), "stryker-config-"),
  );
  const strykerTempDirName = `.stryker-tmp-${String(process.pid)}`;
  const strykerTempDirectory = path.join(
    workspaceDirectory,
    strykerTempDirName,
  );
  try {
    const effectiveConfigPath = path.join(
      scratchDirectory,
      "stryker.effective.json",
    );
    await Bun.write(
      effectiveConfigPath,
      `${JSON.stringify({ ...effectiveConfig, tempDirName: strykerTempDirName }, null, 2)}\n`,
    );
    return await spawnProcess(
      [nodeBin, strykerBin, "run", effectiveConfigPath],
      {
        cwd: workspaceDirectory,
        env: environment,
      },
    );
  } finally {
    await rm(scratchDirectory, { recursive: true, force: true });
    await rm(strykerTempDirectory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.exitCode = await runMutation(process.argv.slice(2));
}
