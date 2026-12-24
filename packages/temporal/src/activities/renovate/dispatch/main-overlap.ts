import nodePath from "node:path";
import {
  closurePackageIds,
  parseLockfile,
  type Lockfile,
} from "@shepherdjerred/ops-model/images/image-selection-lockfile.ts";
import type { RankedRenovateUpdate } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import { nativeVerificationDirectories } from "#activities/renovate/bundle-verification-plan.ts";
import {
  MAIN_BRANCH,
  type RenovateGitHub,
} from "#activities/renovate/publication.ts";
import type { MainOverlapScope } from "#activities/renovate/store.ts";

const { posix } = nodePath;
const BUN_LOCK = "bun.lock";
const REPOSITORY = ".";

// Repository-wide ratchets, reviews, and readers use these root files. No
// package build, typecheck, test, or lint task reads them, and main edits the
// baselines often. Every other root file counts as configuration.
const INERT_ROOT_FILES = new Set([
  ".cap-baseline.json",
  ".coverage-baseline.json",
  ".jscpd-baseline.json",
  ".quality-baseline.json",
  "AGENTS.md",
  "CLAUDE.md",
  "LICENSE",
  "README.md",
]);
const SHARED_CONFIGURATION = [
  "ci/",
  "config/",
  "packages/architecture/",
  "packages/oxlint-config/",
  "patches/",
  "scripts/",
  "typings/",
];

function contains(directory: string, path: string): boolean {
  return directory === REPOSITORY || path.startsWith(`${directory}/`);
}

/** The most specific workspace, or the file's own directory outside of one. */
function owningDirectory(file: string, workspaces: readonly string[]): string {
  let owner: string | undefined;
  for (const directory of workspaces)
    if (contains(directory, file) && directory.length > (owner?.length ?? 0))
      owner = directory;
  return owner ?? posix.dirname(file);
}

function resolvedPackages(directory: string, lock: Lockfile) {
  const ids = closurePackageIds([directory], lock);
  return ids === null ? undefined : [...ids].toSorted().join("\n");
}

/**
 * Workspaces whose resolved packages differ between two lockfiles. `""` is the
 * root workspace. This selects what Turborepo selects from a lockfile change.
 */
function relockedWorkspaces(before: Lockfile, after: Lockfile): string[] {
  if (before.sentinel !== after.sentinel) return [""];
  return [
    ...new Set([...before.workspaces.keys(), ...after.workspaces.keys()]),
  ].filter((directory) => {
    const resolved = resolvedPackages(directory, before);
    return (
      resolved === undefined || resolved !== resolvedPackages(directory, after)
    );
  });
}

function addDependents(directories: Set<string>, lock: Lockfile): void {
  // A set iterates entries added during the loop, so this is transitive.
  for (const directory of directories) {
    const name = lock.workspaces.get(directory)?.name;
    if (name === undefined) continue;
    for (const [dependent, { deps }] of lock.workspaces)
      if (dependent !== "" && Object.hasOwn(deps, name))
        directories.add(dependent);
  }
}

/**
 * Everything the bundle can affect, computed from the verified base and the
 * applied patch. It is journaled so that recovery needs no checkout.
 */
export async function mainOverlapScope(input: {
  repoDir: string;
  baseSha: string;
  changedFiles: readonly string[];
  candidates: readonly RankedRenovateUpdate[];
  git: GitCommandRunner;
}): Promise<MainOverlapScope> {
  const { repoDir, baseSha, changedFiles, git } = input;
  const read = (args: string[]) =>
    git(["git", ...args], { cwd: repoDir, trimStdout: false });
  const before = parseLockfile(await read(["show", `${baseSha}:${BUN_LOCK}`]));
  const tracked = await read(["ls-tree", "-r", "--name-only", "-z", baseSha]);
  const workspaces = [...before.workspaces.keys()].filter(Boolean);
  const directories = new Set([
    ...changedFiles
      .filter((file) => file !== BUN_LOCK)
      .map((file) => owningDirectory(file, workspaces)),
    ...nativeVerificationDirectories(
      new Set(tracked.split("\0").filter(Boolean)),
      input.candidates,
    ),
  ]);
  if (changedFiles.includes(BUN_LOCK)) {
    const after = parseLockfile(
      await Bun.file(`${repoDir}/${BUN_LOCK}`).text(),
    );
    for (const directory of relockedWorkspaces(before, after))
      directories.add(directory === "" ? REPOSITORY : directory);
  }
  addDependents(directories, before);
  return {
    files: [...changedFiles],
    directories: directories.has(REPOSITORY)
      ? [REPOSITORY]
      : [...directories].toSorted(),
  };
}

function isConfiguration(path: string, scope: MainOverlapScope): boolean {
  const parent = posix.dirname(path);
  if (parent === ".") return !INERT_ROOT_FILES.has(path);
  return (
    SHARED_CONFIGURATION.some((prefix) => path.startsWith(prefix)) ||
    // Files such as `packages/scout-for-lol/tsconfig.base.json` configure the
    // workspaces nested below them.
    scope.directories.some((directory) => contains(parent, directory))
  );
}

export function overlappingMainPath(
  paths: Iterable<string>,
  scope: MainOverlapScope,
): string | undefined {
  const files = new Set(scope.files);
  for (const path of paths)
    if (
      path === BUN_LOCK ||
      files.has(path) ||
      scope.directories.some((directory) => contains(directory, path)) ||
      isConfiguration(path, scope)
    )
      return path;
  return undefined;
}

/**
 * Why a bundle verified on `baseSha` needs reverification against `mainSha`, or
 * undefined when its receipt still stands. Missing evidence is a reason.
 */
export async function reverificationReason(
  github: Pick<RenovateGitHub, "mainChangesSince">,
  verified: { baseSha: string; mainOverlap?: MainOverlapScope | undefined },
  mainSha: string | undefined,
): Promise<string | undefined> {
  if (mainSha === verified.baseSha) return undefined;
  if (mainSha === undefined)
    return "Main could not be read. The bundle will be reverified.";
  if (verified.mainOverlap === undefined)
    return "Main changed and this publication did not record what it affects. The bundle will be reverified.";
  const changes = await github.mainChangesSince(verified.baseSha, mainSha);
  if (changes.paths === undefined)
    return `Main changed and the changes could not be compared: ${changes.reason} The bundle will be reverified.`;
  const path = overlappingMainPath(changes.paths, verified.mainOverlap);
  return path === undefined
    ? undefined
    : `Main changed ${path}, which can affect the verified bundle. The bundle will be reverified.`;
}

export async function currentMainReverificationReason(
  github: Pick<RenovateGitHub, "mainChangesSince" | "branchHead">,
  verified: Parameters<typeof reverificationReason>[1],
): Promise<string | undefined> {
  return await reverificationReason(
    github,
    verified,
    await github.branchHead(MAIN_BRANCH),
  );
}
