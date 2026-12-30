import type { CapturedResult } from "#lib/spawn-capture.ts";
import {
  defaultGitSyncRunner,
  resolveToolkitBuildStamp,
  type GitSyncRunner,
  type ToolkitBuildStamp,
} from "#lib/version/build-stamp.ts";

type InstallMode =
  | { readonly kind: "build" | "if-stale" | "preview" }
  | { readonly kind: "signed-artifact"; readonly file: string };

export function parseInstallMode(
  args: readonly string[],
  platform: string,
): InstallMode {
  if (args.length === 0) return { kind: "build" };
  if (args.length === 1 && args[0] === "--if-stale")
    return { kind: "if-stale" };
  if (args.length === 1 && args[0] === "--preview") return { kind: "preview" };
  const file = args[1];
  if (
    file !== undefined &&
    file.length > 0 &&
    args.length === 2 &&
    args[0] === "--from-signed-artifact"
  ) {
    if (platform !== "darwin") {
      throw new Error("Signed Toolkit artifact installation requires macOS");
    }
    return { kind: "signed-artifact", file };
  }
  throw new Error(
    "Usage: bun run install:local [--if-stale | --preview | --from-signed-artifact <file>]",
  );
}

export function installCheckoutRoot(
  cwd: string,
  runGit: GitSyncRunner = defaultGitSyncRunner,
): string {
  const result = runGit(["rev-parse", "--show-toplevel"], cwd);
  const root = result.stdout.trim();
  if (result.exitCode !== 0 || root.length === 0) {
    throw new Error(
      "install:local must run inside a git checkout of the monorepo",
    );
  }
  return root;
}

export function verifiedInstallStamp(
  root: string,
  runGit: GitSyncRunner = defaultGitSyncRunner,
): ToolkitBuildStamp {
  const stamp = resolveToolkitBuildStamp(root, { runGit });
  if (stamp === null) {
    throw new Error(`Could not read the Toolkit build revision in ${root}`);
  }
  const status = runGit(
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ],
    root,
  );
  const index = runGit(["ls-files", "-v", "-z"], root);
  if (status.exitCode !== 0 || index.exitCode !== 0) {
    throw new Error(
      `Could not verify that the Toolkit checkout is clean in ${root}`,
    );
  }
  // Git status can omit changes to assume-unchanged and skip-worktree entries.
  const hasUncheckedPaths = index.stdout
    .split("\0")
    .some((line) => /^[a-zS] /u.test(line));
  if (hasUncheckedPaths || status.stdout.length > 0) {
    throw new Error(
      `Toolkit checkout ${root} does not match ${stamp.commit}. Use a clean checkout for a stamped install, or --preview for local edits.`,
    );
  }
  const head = runGit(["rev-parse", "--verify", "HEAD"], root);
  if (head.exitCode !== 0 || head.stdout.trim() !== stamp.commit) {
    throw new Error(
      `Toolkit checkout ${root} changed while verifying the build revision.`,
    );
  }
  return stamp;
}

export function assertInstallSourceUnchanged(
  root: string,
  initial: ToolkitBuildStamp,
  runGit: GitSyncRunner = defaultGitSyncRunner,
): void {
  const current = verifiedInstallStamp(root, runGit);
  if (
    current.commit !== initial.commit ||
    current.inputDigest !== initial.inputDigest
  ) {
    throw new Error(
      `Toolkit checkout ${root} changed during installation. Retry from a clean checkout.`,
    );
  }
}

export function installedStampMatches(
  result: CapturedResult,
  expected: ToolkitBuildStamp,
): boolean {
  if (result.exitCode !== 0) return false;
  try {
    const version: unknown = JSON.parse(result.stdout);
    if (version === null || typeof version !== "object") return false;
    const fields = new Map<string, unknown>(Object.entries(version));
    return (
      fields.get("commit") === expected.commit &&
      fields.get("inputDigest") === expected.inputDigest
    );
  } catch {
    // Older Toolkit binaries and preview builds may not expose a stamp.
    return false;
  }
}
