import { ESLint } from "eslint";
import path from "node:path";
import { Project } from "ts-morph";
import { z } from "zod";

import { run } from "../lib/run.ts";

const OwnerSchema = z
  .object({
    packageJson: z.string().min(1),
    tsconfig: z.string().min(1),
    eslintConfig: z.string().min(1).optional(),
    oxlintConfig: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (owner) =>
      (owner.eslintConfig !== undefined) !== (owner.oxlintConfig !== undefined),
    {
      error: "owner must define exactly one of eslintConfig or oxlintConfig",
    },
  );

const ScriptMigrationSchema = z
  .object({
    source: z.string().endsWith(".sh"),
    disposition: z.enum(["port", "remove-wrapper", "delete", "retain"]),
    reason: z.string().min(1),
    replacement: z.string().endsWith(".ts").optional(),
    owner: OwnerSchema.optional(),
    tests: z.array(z.string().endsWith(".test.ts")).min(1).optional(),
  })
  .strict();

const ManifestSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(1),
    scripts: z.array(ScriptMigrationSchema),
  })
  .strict();

const PackageSchema = z.looseObject({
  scripts: z.record(z.string(), z.string()),
});

type ScriptMigration = z.infer<typeof ScriptMigrationSchema>;
const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

export function validateManifestStructure(
  entries: ScriptMigration[],
): string[] {
  const errors: string[] = [];
  const seenSources = new Set<string>();
  for (const entry of entries) {
    if (seenSources.has(entry.source)) {
      errors.push(`duplicate manifest source: ${entry.source}`);
    }
    seenSources.add(entry.source);
    if (entry.disposition === "port") {
      if (entry.replacement === undefined) {
        errors.push(`port is missing replacement: ${entry.source}`);
      }
      if (entry.owner === undefined) {
        errors.push(`port is missing owner: ${entry.source}`);
      }
      if (entry.tests === undefined) {
        errors.push(`port is missing tests: ${entry.source}`);
      }
    } else if (
      entry.replacement !== undefined ||
      entry.owner !== undefined ||
      entry.tests !== undefined
    ) {
      errors.push(
        `non-port entry has replacement quality metadata: ${entry.source}`,
      );
    }
  }
  return errors;
}

async function existingTrackedShellScripts(): Promise<string[]> {
  const result = await run(
    ["git", "ls-files", "-z", "*.sh", ":(exclude)sandbox/**"],
    { capture: true, secret: true, cwd: REPOSITORY_ROOT },
  );
  const paths = result.stdout.split("\0").filter((filePath) => filePath !== "");
  const checks = await Promise.all(
    paths.map(async (filePath) => ({
      exists: await Bun.file(path.resolve(REPOSITORY_ROOT, filePath)).exists(),
      path: filePath,
    })),
  );
  return checks
    .filter(({ exists }) => exists)
    .map(({ path: filePath }) => filePath);
}

/**
 * ts-morph and ESLint instances are memoized per config path, not per manifest
 * entry. Both are only ever asked a boolean about the entry's replacement file
 * — is it in the program, is it linted — but constructing a Project with
 * `skipAddingFilesFromTsConfig: false` loads the owner's ENTIRE TypeScript
 * program. The manifest's 33 owned entries name just 9 distinct tsconfigs, with
 * scripts/tsconfig.json alone appearing 17 times, so the uncached form paid for
 * the same program load 17 times over.
 *
 * Keyed on the resolved absolute path: two entries naming the same config get
 * the same instance, and a different config still gets its own. Nothing here is
 * mutated after construction, so sharing is safe.
 */
const projectsByTsconfig = new Map<string, Project>();

function projectForTsconfig(tsConfigFilePath: string): Project {
  const cached = projectsByTsconfig.get(tsConfigFilePath);
  if (cached !== undefined) {
    return cached;
  }
  const project = new Project({
    tsConfigFilePath,
    skipAddingFilesFromTsConfig: false,
  });
  projectsByTsconfig.set(tsConfigFilePath, project);
  return project;
}

const eslintsByConfig = new Map<string, ESLint>();

function eslintForConfig(overrideConfigFile: string): ESLint {
  const cached = eslintsByConfig.get(overrideConfigFile);
  if (cached !== undefined) {
    return cached;
  }
  const eslint = new ESLint({ cwd: REPOSITORY_ROOT, overrideConfigFile });
  eslintsByConfig.set(overrideConfigFile, eslint);
  return eslint;
}

const OXLINT_RUN_BIN = path.resolve(
  REPOSITORY_ROOT,
  "packages/oxlint-config/bin/oxlint-run.mjs",
);

async function lintedFilesForOxlintConfig(
  oxlintConfigPath: string,
  targetFiles: readonly string[],
): Promise<ReadonlySet<string>> {
  const result = await run(
    [
      "node",
      OXLINT_RUN_BIN,
      "--debug=files",
      "--disable-nested-config",
      "--no-error-on-unmatched-pattern",
      "-c",
      oxlintConfigPath,
      ...targetFiles,
    ],
    {
      capture: true,
      echoCapturedStdout: false,
      cwd: REPOSITORY_ROOT,
    },
  );
  return new Set(
    result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((line) => path.resolve(REPOSITORY_ROOT, line)),
  );
}

async function collectOxlintFilesByConfig(
  completedPorts: readonly ScriptMigration[],
): Promise<Map<string, ReadonlySet<string>>> {
  const targetsByConfig = new Map<string, Set<string>>();
  for (const entry of completedPorts) {
    if (
      entry.replacement === undefined ||
      entry.owner?.oxlintConfig === undefined
    ) {
      continue;
    }
    const replacementPath = path.resolve(REPOSITORY_ROOT, entry.replacement);
    if (!(await Bun.file(replacementPath).exists())) {
      continue;
    }
    const configPath = path.resolve(REPOSITORY_ROOT, entry.owner.oxlintConfig);
    const bucket = targetsByConfig.get(configPath) ?? new Set<string>();
    bucket.add(entry.replacement);
    targetsByConfig.set(configPath, bucket);
  }
  const entries = await Promise.all(
    [...targetsByConfig.entries()].map(
      async ([configPath, targets]) =>
        [
          configPath,
          await lintedFilesForOxlintConfig(configPath, [...targets]),
        ] as const,
    ),
  );
  return new Map(entries);
}

async function validateLintConfig(
  owner: NonNullable<ScriptMigration["owner"]>,
  replacement: string,
  oxlintFilesByConfig: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<string[]> {
  if (owner.oxlintConfig !== undefined) {
    const oxlintConfigPath = path.resolve(REPOSITORY_ROOT, owner.oxlintConfig);
    const lintedFiles = oxlintFilesByConfig.get(oxlintConfigPath);
    return lintedFiles?.has(path.resolve(REPOSITORY_ROOT, replacement)) === true
      ? []
      : [`${replacement} is ignored by ${owner.oxlintConfig}`];
  }
  if (owner.eslintConfig !== undefined) {
    const eslint = eslintForConfig(
      path.resolve(REPOSITORY_ROOT, owner.eslintConfig),
    );
    if (
      (await eslint.calculateConfigForFile(
        path.resolve(REPOSITORY_ROOT, replacement),
      )) === undefined
    ) {
      return [`${replacement} is ignored by ${owner.eslintConfig}`];
    }
  }
  return [];
}

async function validateCompletedPort(
  entry: ScriptMigration,
  oxlintFilesByConfig: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<string[]> {
  if (
    entry.replacement === undefined ||
    entry.owner === undefined ||
    entry.tests === undefined
  ) {
    return [`port quality metadata is incomplete: ${entry.source}`];
  }
  const errors: string[] = [];
  if (
    !(await Bun.file(path.resolve(REPOSITORY_ROOT, entry.replacement)).exists())
  ) {
    return [
      `shell source was removed before its replacement existed: ${entry.source}`,
    ];
  }
  for (const testPath of entry.tests) {
    if (!(await Bun.file(path.resolve(REPOSITORY_ROOT, testPath)).exists())) {
      errors.push(`missing migration test ${testPath} for ${entry.source}`);
    }
  }
  const replacementName = path.basename(entry.replacement);
  const testSources = await Promise.all(
    entry.tests.map((testPath) =>
      Bun.file(path.resolve(REPOSITORY_ROOT, testPath)).text(),
    ),
  );
  if (
    !entry.tests.includes(entry.replacement) &&
    !testSources.some((source) => source.includes(replacementName))
  ) {
    errors.push(`${entry.replacement} is not loaded by its migration tests`);
  }

  const packageData = PackageSchema.parse(
    await Bun.file(
      path.resolve(REPOSITORY_ROOT, entry.owner.packageJson),
    ).json(),
  );
  for (const task of ["typecheck", "lint", "test", "test:coverage"]) {
    if (packageData.scripts[task] === undefined) {
      errors.push(
        `${entry.owner.packageJson} does not define the standard ${task} task`,
      );
    }
  }

  const project = projectForTsconfig(
    path.resolve(REPOSITORY_ROOT, entry.owner.tsconfig),
  );
  if (
    project.getSourceFile(path.resolve(REPOSITORY_ROOT, entry.replacement)) ===
    undefined
  ) {
    errors.push(
      `${entry.replacement} is not included by ${entry.owner.tsconfig}`,
    );
  }

  errors.push(
    ...(await validateLintConfig(
      entry.owner,
      entry.replacement,
      oxlintFilesByConfig,
    )),
  );
  return errors;
}

export async function checkScriptMigrations(): Promise<void> {
  const manifest = ManifestSchema.parse(
    await Bun.file(`${import.meta.dir}/../script-migrations.json`).json(),
  );
  const errors = validateManifestStructure(manifest.scripts);
  const manifestSources = new Set(manifest.scripts.map(({ source }) => source));
  for (const source of await existingTrackedShellScripts()) {
    if (!manifestSources.has(source)) {
      errors.push(`tracked shell script is missing from manifest: ${source}`);
    }
  }

  const completedPorts: ScriptMigration[] = [];
  for (const entry of manifest.scripts) {
    const sourceExists = await Bun.file(
      path.resolve(REPOSITORY_ROOT, entry.source),
    ).exists();
    if (!sourceExists && entry.disposition === "retain") {
      errors.push(`retained shell script is missing: ${entry.source}`);
    }
    if (!sourceExists && entry.disposition === "port") {
      completedPorts.push(entry);
    }
  }

  const oxlintFilesByConfig = await collectOxlintFilesByConfig(completedPorts);
  for (const entry of completedPorts) {
    errors.push(...(await validateCompletedPort(entry, oxlintFilesByConfig)));
  }

  if (errors.length > 0) {
    throw new Error(
      `Shell-to-Bun migration guard failed:\n${errors
        .map((error) => `- ${error}`)
        .join("\n")}`,
    );
  }
  console.log(
    `script migrations: ${manifest.scripts.length.toString()} classified, all active ports owned`,
  );
}

if (import.meta.main) {
  await checkScriptMigrations();
}
