import path from "node:path";

export type BuildNumberSource =
  | "ci-build-number"
  | "facet-ios-build-number"
  | "ci-pipeline-number"
  | "git-commit-count";

export type ResolvedBuildNumber = {
  readonly buildNumber: number;
  readonly source: BuildNumberSource;
};

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/u.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Resolves a deterministic, monotonically increasing iOS `CURRENT_PROJECT_VERSION`.
 *
 * Precedence:
 * 1. `CI_BUILD_NUMBER` (Xcode Cloud)
 * 2. `FACET_IOS_BUILD_NUMBER` (explicit override)
 * 3. `CI_PIPELINE_NUMBER` (Woodpecker CI)
 * 4. `git rev-list --count HEAD` + optional base offset
 */
export function resolveIosBuildNumber(options: {
  env: Record<string, string | undefined>;
  gitCommitCount: () => number;
  baseOffset?: number;
}): ResolvedBuildNumber {
  const offset = options.baseOffset ?? 0;
  const ciBuild = parsePositiveInt(options.env["CI_BUILD_NUMBER"]);
  if (ciBuild !== undefined) {
    return { buildNumber: ciBuild + offset, source: "ci-build-number" };
  }
  const explicit = parsePositiveInt(options.env["FACET_IOS_BUILD_NUMBER"]);
  if (explicit !== undefined) {
    return { buildNumber: explicit + offset, source: "facet-ios-build-number" };
  }
  const pipeline = parsePositiveInt(options.env["CI_PIPELINE_NUMBER"]);
  if (pipeline !== undefined) {
    return { buildNumber: pipeline + offset, source: "ci-pipeline-number" };
  }
  const commits = options.gitCommitCount();
  if (!Number.isSafeInteger(commits) || commits < 1) {
    throw new Error(
      `Expected positive git commit count, received ${String(commits)}.`,
    );
  }
  return { buildNumber: commits + offset, source: "git-commit-count" };
}

function readGitCommitCount(repoRoot: string): number {
  const result = Bun.spawnSync(["git", "rev-list", "--count", "HEAD"], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    const stderr = new TextDecoder().decode(result.stderr).trim();
    throw new Error(`git rev-list --count HEAD failed: ${stderr}`);
  }
  const stdout = new TextDecoder().decode(result.stdout).trim();
  const parsed = parsePositiveInt(stdout);
  if (parsed === undefined) {
    throw new Error(`Unexpected git rev-list output: "${stdout}"`);
  }
  return parsed;
}

if (import.meta.main) {
  const repoRoot = path.resolve(import.meta.dir, "../../..");
  const args = process.argv.slice(2);
  const asXcodeFlag = args.includes("--xcode-flag");
  const resolved = resolveIosBuildNumber({
    env: Bun.env,
    gitCommitCount: () => readGitCommitCount(repoRoot),
  });
  if (asXcodeFlag) {
    process.stdout.write(
      `CURRENT_PROJECT_VERSION=${String(resolved.buildNumber)}\n`,
    );
  } else {
    process.stdout.write(`${String(resolved.buildNumber)}\n`);
  }
}
