export const TOOLKIT_BUILD_INPUT_PATHS = [
  "packages/toolkit/package.json",
  "packages/toolkit/src",
  "packages/toolkit/scripts",
  "packages/toolkit/skills",
  "packages/delivery/package.json",
  "packages/delivery/src/shared",
  "packages/ops-model/package.json",
  "packages/ops-model/catalog-document.json",
  "packages/ops-model/catalog-document.schema.json",
  "packages/ops-model/platform-policy.json",
  "packages/ops-model/services.json",
  "packages/ops-model/src",
  "packages/tracker/package.json",
  "packages/tracker/src/shared",
  "packages/code-review/package.json",
  "packages/code-review/src",
  "packages/version-catalog/package.json",
  "packages/version-catalog/src",
  "packages/config/package.json",
  "packages/config/src",
  "packages/llm-models/package.json",
  "packages/llm-models/src",
  "packages/unix-socket-daemon/package.json",
  "packages/unix-socket-daemon/src",
  "packages/mc-harness/package.json",
  "packages/mc-harness/src/protocol",
  "packages/mc-harness/src/playtest/define.ts",
  "packages/browser/package.json",
  "packages/browser/src/client",
  "packages/browser/src/contract",
  "packages/browser/src/protocol",
] as const;

const NON_RUNTIME_PATH_PATTERNS = [
  /\.(?:test|spec)\.[cm]?[jt]sx?$/u,
  /(?:^|\/)(?:__tests__|__snapshots__|fixtures|testing)\//u,
] as const;

/**
 * Runtime files bundled into the compiled `toolkit` binary.
 * Excludes co-located tests, fixtures, and Markdown docs outside
 * `packages/toolkit/skills/` (whose `SKILL.md` files are bundled assets).
 */
export function isToolkitBuildInputFile(filePath: string): boolean {
  if (NON_RUNTIME_PATH_PATTERNS.some((pattern) => pattern.test(filePath))) {
    return false;
  }
  if (
    /\.md$/iu.test(filePath) &&
    !filePath.startsWith("packages/toolkit/skills/")
  ) {
    return false;
  }
  return true;
}

export function buildLsTreeArgs(ref: string): readonly string[] {
  return ["ls-tree", "-r", ref, "--", ...TOOLKIT_BUILD_INPUT_PATHS];
}

export type ToolkitBuildStamp = {
  readonly commit: string;
  readonly inputDigest: string;
  readonly builtAt: string;
};

export type GitSyncRunner = (
  args: readonly string[],
  cwd?: string,
) => { readonly exitCode: number | null; readonly stdout: string };

export function defaultGitSyncRunner(
  args: readonly string[],
  cwd?: string,
): { readonly exitCode: number | null; readonly stdout: string } {
  try {
    const proc = Bun.spawnSync(["git", ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    return { exitCode: proc.exitCode, stdout: proc.stdout.toString() };
  } catch {
    return { exitCode: 1, stdout: "" };
  }
}

export function filterInputTreeLines(lsTreeOutput: string): string {
  return lsTreeOutput
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => {
      if (line.length === 0) return false;
      const tabIndex = line.indexOf("\t");
      if (tabIndex === -1) return true;
      return isToolkitBuildInputFile(line.slice(tabIndex + 1));
    })
    .join("\n");
}

export function computeInputTreeDigest(lsTreeOutput: string): string {
  return new Bun.CryptoHasher("sha256")
    .update(filterInputTreeLines(lsTreeOutput))
    .digest("hex");
}

export function buildDefineFlags(
  stamp?: ToolkitBuildStamp | null,
): readonly string[] {
  if (stamp == null) {
    return [];
  }
  return [
    "--define",
    `TOOLKIT_BUILD_COMMIT=${JSON.stringify(stamp.commit)}`,
    "--define",
    `TOOLKIT_BUILD_INPUT_DIGEST=${JSON.stringify(stamp.inputDigest)}`,
    "--define",
    `TOOLKIT_BUILT_AT=${JSON.stringify(stamp.builtAt)}`,
  ];
}

export function resolveToolkitBuildStamp(
  cwd: string,
  options: {
    readonly now?: Date | undefined;
    readonly runGit?: GitSyncRunner | undefined;
  } = {},
): ToolkitBuildStamp | null {
  const runGit = options.runGit ?? defaultGitSyncRunner;
  const topRes = runGit(["rev-parse", "--show-toplevel"], cwd);
  const repoRoot = topRes.stdout.trim();
  if (topRes.exitCode !== 0 || repoRoot.length === 0) {
    return null;
  }
  const headRes = runGit(["rev-parse", "HEAD"], repoRoot);
  const commit = headRes.stdout.trim();
  if (headRes.exitCode !== 0 || commit.length === 0) {
    return null;
  }
  const treeRes = runGit(buildLsTreeArgs("HEAD"), repoRoot);
  if (treeRes.exitCode !== 0 || treeRes.stdout.trim().length === 0) {
    return null;
  }
  return {
    commit,
    inputDigest: computeInputTreeDigest(treeRes.stdout),
    builtAt: (options.now ?? new Date()).toISOString(),
  };
}
