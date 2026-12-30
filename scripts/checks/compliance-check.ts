import { Glob } from "bun";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadLocalVerification } from "../lib/local-verification.ts";
import {
  collectLintMaxWarningsErrors,
  collectLintTargetErrors,
  collectRequiredScriptErrors,
  staleExemptionErrors,
} from "./compliance-required-scripts.ts";
import { collectArchitectureGapErrors } from "./compliance/architecture-gaps.ts";
import { collectArchitectureOptInErrors } from "./compliance/architecture-opt-in.ts";
import { collectCargoProfileErrors } from "./compliance/cargo-profile.ts";
import { collectKnipGenerateSyncErrors } from "./compliance/knip-sync.ts";
import { collectRecipeCompatibilityErrors } from "./compliance/recipe-compatibility.ts";
import { collectTsconfigErrors } from "./compliance/tsconfig-strictness.ts";
import { collectTypeScriptToolchainErrors } from "./compliance/typescript-toolchain.ts";
import { collectVersionCatalogCompatibilityErrors } from "./compliance/version-catalog-compatibility.ts";
import { collectWorkspaceLayerErrors } from "./compliance/workspace-layers.ts";
import { collectWorkspaceMetadataErrors } from "./compliance/workspace-metadata.ts";
import { collectUncoveredListErrors } from "./script-coverage/repository.ts";

const PackageJsonSchema = z
  .object({
    name: z.string().optional(),
    type: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
    peerDependencies: z.record(z.string(), z.string()).optional(),
    scripts: z.record(z.string(), z.string()).optional(),
  })
  .loose();

const WorkspacePatternSchema = z
  .string()
  .min(1)
  .refine(
    (pattern) => {
      const pathPattern = pattern.startsWith("!") ? pattern.slice(1) : pattern;
      return (
        pathPattern.length > 0 &&
        pathPattern === pathPattern.trim() &&
        pathPattern !== "." &&
        !pathPattern.startsWith("/") &&
        !pathPattern.endsWith("/") &&
        !pathPattern.endsWith("/package.json") &&
        !pathPattern.includes("\\") &&
        !pathPattern.split("/").includes("..")
      );
    },
    {
      error:
        "workspace patterns must be relative package directories without parent traversal",
    },
  );

const WorkspacePatternsSchema = z
  .array(WorkspacePatternSchema)
  .min(1)
  .superRefine((patterns, context) => {
    const seen = new Set<string>();
    for (const [index, pattern] of patterns.entries()) {
      if (seen.has(pattern)) {
        context.addIssue({
          code: "custom",
          message: `duplicate workspace pattern: ${pattern}`,
          path: [index],
        });
      }
      seen.add(pattern);
    }
  });

const RootPackageJsonSchema = z
  .object({
    workspaces: z.union([
      WorkspacePatternsSchema,
      z.object({ packages: WorkspacePatternsSchema }),
    ]),
  })
  .loose();

function getWorkspacePatterns(
  rootPackageJson: z.infer<typeof RootPackageJsonSchema>,
): string[] {
  return Array.isArray(rootPackageJson.workspaces)
    ? rootPackageJson.workspaces
    : rootPackageJson.workspaces.packages;
}

function scanWorkspacePattern(root: string, pattern: string): string[] {
  const packagePaths = [
    ...new Glob(`${pattern}/package.json`).scanSync({
      cwd: root,
      onlyFiles: true,
    }),
  ].sort((left, right) => left.localeCompare(right));
  if (packagePaths.length === 0) {
    throw new Error(`workspace pattern matched no packages: ${pattern}`);
  }
  return packagePaths.map((packagePath) =>
    packagePath.replaceAll("\\", "/").slice(0, -"/package.json".length),
  );
}

function resolveWorkspaceDirectories(
  root: string,
  workspacePatterns: string[],
): string[] {
  const includedByPattern = new Map<string, string>();
  for (const pattern of workspacePatterns.filter(
    (candidate) => !candidate.startsWith("!"),
  )) {
    for (const directory of scanWorkspacePattern(root, pattern)) {
      const previousPattern = includedByPattern.get(directory);
      if (previousPattern !== undefined) {
        throw new Error(
          `workspace ${directory} is matched by both ${previousPattern} and ${pattern}`,
        );
      }
      includedByPattern.set(directory, pattern);
    }
  }

  for (const pattern of workspacePatterns.filter((candidate) =>
    candidate.startsWith("!"),
  )) {
    for (const directory of scanWorkspacePattern(root, pattern.slice(1))) {
      includedByPattern.delete(directory);
    }
  }

  return [...includedByPattern.keys()].sort((left, right) =>
    left.localeCompare(right),
  );
}

export async function findComplianceErrors(
  root: string,
  options: { readonly workspaceLayers?: boolean } = {},
): Promise<string[]> {
  const rootPackageJson = RootPackageJsonSchema.parse(
    await Bun.file(`${root}/package.json`).json(),
  );
  const workspacePatterns = getWorkspacePatterns(rootPackageJson);
  const errors: string[] = [];
  if (workspacePatterns.some((pattern) => pattern.startsWith("!"))) {
    errors.push("package.json contains excluded workspaces (!packages/...)");
  }

  const packages = new Map<string, z.infer<typeof PackageJsonSchema>>();
  for (const directory of resolveWorkspaceDirectories(
    root,
    workspacePatterns,
  )) {
    packages.set(
      directory,
      PackageJsonSchema.parse(
        await Bun.file(`${root}/${directory}/package.json`).json(),
      ),
    );
  }

  const localVerification = await loadLocalVerification(root, packages);
  errors.push(...localVerification.errors);

  const usedExemptions = new Set<string>();
  for (const [directory, packageJson] of packages) {
    errors.push(...collectTypeScriptToolchainErrors(directory, packageJson));
    errors.push(
      ...collectLintMaxWarningsErrors({
        directory,
        scripts: packageJson.scripts,
      }),
    );
    if (directory === "scripts") continue;
    errors.push(
      ...(await collectLintTargetErrors({
        root,
        directory,
        scripts: packageJson.scripts,
        workspaces: packages.keys(),
      })),
    );
    errors.push(
      ...(await collectRequiredScriptErrors({
        root,
        directory,
        scripts: packageJson.scripts,
        scriptNames: localVerification.scriptNames.get(directory),
        usedExemptions,
      })),
    );
  }
  errors.push(...staleExemptionErrors(packages, usedExemptions));
  errors.push(...(await collectArchitectureOptInErrors(root, packages)));
  errors.push(...(await collectArchitectureGapErrors(root, packages.keys())));
  errors.push(...(await collectKnipGenerateSyncErrors(root, packages)));
  errors.push(...(await collectCargoProfileErrors(root, packages)));
  errors.push(...(await collectTsconfigErrors(root, packages.keys())));
  if (options.workspaceLayers === true) {
    errors.push(...collectWorkspaceLayerErrors(packages));
  }
  errors.push(...(await collectWorkspaceMetadataErrors(root, packages)));
  return errors;
}

if (import.meta.main) {
  const root = fileURLToPath(new URL("../..", import.meta.url)).replace(
    /[/\\]$/,
    "",
  );
  const errors = [
    ...(await findComplianceErrors(root, { workspaceLayers: true })),
    ...(await collectRecipeCompatibilityErrors(root)),
    ...(await collectVersionCatalogCompatibilityErrors(root)),
    ...(await collectUncoveredListErrors(root)),
  ];
  if (errors.length > 0) {
    for (const error of errors) console.error(`FAIL: ${error}`);
    throw new Error(
      `Compliance check failed with ${errors.length.toString()} error(s)`,
    );
  }
  console.log("All packages compliant");
}
