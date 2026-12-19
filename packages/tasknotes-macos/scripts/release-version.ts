import { randomUUID } from "node:crypto";
import { lstat, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fail } from "./script-io.ts";

// ─── CLI argument parsing & version updates ─────────────────────────────────

export type ReleaseArgs = {
  readonly dryRun: boolean;
  readonly version?: string;
  readonly build?: string;
  readonly bumpBuild: boolean;
};

export type ProjectVersionUpdateResult = {
  readonly updatedText: string;
  readonly previousVersion: string;
  readonly previousBuild: string;
  readonly nextVersion: string;
  readonly nextBuild: string;
  readonly changed: boolean;
};

const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Z.-]+)?$/i;
const positiveIntPattern = /^[1-9]\d*$/;

function requireFlagValue(
  flag: string,
  expectation: string,
  pattern: RegExp,
  next: string | undefined,
): string {
  if (next === undefined || !pattern.test(next)) {
    fail(`${flag} requires ${expectation} (received ${next ?? "<missing>"})`);
  }
  return next;
}

export function parseReleaseArgs(argv: readonly string[]): ReleaseArgs {
  let dryRun = false;
  let version: string | undefined;
  let build: string | undefined;
  let bumpBuild = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) {
      fail(`missing release argument at position ${String(index)}`);
    }
    switch (arg) {
      case "--dry-run": {
        dryRun = true;

        break;
      }
      case "--bump-build": {
        bumpBuild = true;

        break;
      }
      case "--version": {
        version = requireFlagValue(
          "--version",
          "a semantic version like 1.2.3",
          semverPattern,
          argv[++index],
        );

        break;
      }
      case "--build": {
        build = requireFlagValue(
          "--build",
          "a positive integer build number",
          positiveIntPattern,
          argv[++index],
        );

        break;
      }
      default: {
        fail(`unknown release argument: ${arg}`);
      }
    }
  }

  if (bumpBuild && build !== undefined) {
    fail("--bump-build and --build cannot be used together");
  }

  return {
    dryRun,
    bumpBuild,
    ...(version === undefined ? {} : { version }),
    ...(build === undefined ? {} : { build }),
  };
}

export function applyProjectVersionUpdates(
  projectYml: string,
  options: {
    readonly version?: string;
    readonly build?: string;
    readonly bumpBuild?: boolean;
  },
): ProjectVersionUpdateResult {
  const versionMatch = /^(\s*MARKETING_VERSION:\s*)"([^"]+)"/m.exec(projectYml);
  const buildMatch = /^(\s*CURRENT_PROJECT_VERSION:\s*)"([^"]+)"/m.exec(
    projectYml,
  );
  if (
    versionMatch?.[1] === undefined ||
    versionMatch[2] === undefined ||
    buildMatch?.[1] === undefined ||
    buildMatch[2] === undefined
  ) {
    fail(
      "project.yml must define quoted MARKETING_VERSION and CURRENT_PROJECT_VERSION settings",
    );
  }
  const previousVersion = versionMatch[2];
  const previousBuild = buildMatch[2];
  const nextVersion = options.version ?? previousVersion;

  let nextBuild = previousBuild;
  if (options.build !== undefined) {
    nextBuild = options.build;
  } else if (options.bumpBuild === true) {
    if (!positiveIntPattern.test(previousBuild)) {
      fail(
        `CURRENT_PROJECT_VERSION in project.yml must be a positive integer to bump (found ${previousBuild})`,
      );
    }
    nextBuild = String(Number(previousBuild) + 1);
  }

  let updatedText = projectYml;
  if (nextVersion !== previousVersion) {
    updatedText = updatedText.replace(
      /^(\s*MARKETING_VERSION:\s*)"([^"]+)"/m,
      `$1"${nextVersion}"`,
    );
  }
  if (nextBuild !== previousBuild) {
    updatedText = updatedText.replace(
      /^(\s*CURRENT_PROJECT_VERSION:\s*)"([^"]+)"/m,
      `$1"${nextBuild}"`,
    );
  }
  return {
    updatedText,
    previousVersion,
    previousBuild,
    nextVersion,
    nextBuild,
    changed: updatedText !== projectYml,
  };
}

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await lstat(candidate);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * Atomically promotes a staged release directory into `targetDir`, restoring the
 * previous `targetDir` if the promotion rename fails.
 */
export async function atomicSwapDirectory(
  stagingDir: string,
  targetDir: string,
  options?: {
    readonly renameImpl?: (from: string, to: string) => Promise<void>;
  },
): Promise<void> {
  const move = options?.renameImpl ?? rename;
  const hadExistingTarget = await pathExists(targetDir);
  const backupDir = path.join(
    path.dirname(targetDir),
    `.${path.basename(targetDir)}.rollback-${randomUUID().slice(0, 8)}`,
  );

  if (hadExistingTarget) {
    await move(targetDir, backupDir);
  }
  try {
    await move(stagingDir, targetDir);
  } catch (error) {
    if (hadExistingTarget) {
      await move(backupDir, targetDir);
    }
    throw error;
  }
  if (hadExistingTarget) {
    await rm(backupDir, { recursive: true, force: true });
  }
}

/**
 * Finalizes a staged release directory. Real releases atomically replace
 * `targetDir`; dry runs promote into a sibling `*-dry-run` directory so any
 * existing notarized release in `targetDir` is never overwritten.
 */
export async function finalizeStagedRelease(
  stagingDir: string,
  targetDir: string,
  options: {
    readonly dryRun: boolean;
    readonly dryRunTargetDir?: string;
    readonly renameImpl?: (from: string, to: string) => Promise<void>;
  },
): Promise<{
  readonly outputDir: string;
  readonly promotedToRelease: boolean;
}> {
  const swapOptions =
    options.renameImpl === undefined
      ? undefined
      : { renameImpl: options.renameImpl };
  if (options.dryRun) {
    const dryRunDir =
      options.dryRunTargetDir ??
      path.join(path.dirname(targetDir), `${path.basename(targetDir)}-dry-run`);
    await atomicSwapDirectory(stagingDir, dryRunDir, swapOptions);
    return { outputDir: dryRunDir, promotedToRelease: false };
  }
  await atomicSwapDirectory(stagingDir, targetDir, swapOptions);
  return { outputDir: targetDir, promotedToRelease: true };
}
