import { newerBrowserBase, withReleaseSites } from "./playwright-baseline.ts";
import {
  dependencyClosure,
  loadWorkspaces,
} from "../selectors/select-image-targets-workspaces.ts";
import { onlyGateChanges } from "./playwright-gate-inputs.ts";
import { privateLockOwner } from "./playwright-lock-inputs.ts";
import {
  allPlaywrightTargets,
  selectPlaywrightTargets,
  type PlaywrightSelection,
} from "./playwright-targets.ts";

type Execute = (argv: readonly string[]) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
}>;

export async function browserChangedPaths(
  base: string,
  execute: Execute,
): Promise<string[]> {
  const result = await execute([
    "git",
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    "HEAD",
  ]);
  if (result.exitCode !== 0) throw new Error("git diff failed");
  return result.stdout.split("\0").filter((entry) => entry !== "");
}

async function readPair(execute: Execute, base: string, path: string) {
  const read = async (commit: string) => {
    const result = await execute(["git", "show", `${commit}:${path}`]);
    if (result.exitCode !== 0) throw new Error(`Cannot compare ${path}`);
    return result.stdout;
  };
  return Promise.all([read(base), read("HEAD")]);
}

async function isolatedGates(execute: Execute, base: string): Promise<boolean> {
  for (const path of ["package.json", "turbo.json"] as const) {
    const [before, after] = await readPair(execute, base, path);
    if (!onlyGateChanges(path, before, after)) return false;
  }
  return true;
}

/** Used on a verified browser baseline or the local committed diff. The
 * cumulative release diff still selects both required site producers. */
export async function selectBrowserComparison(
  paths: readonly string[],
  root: string,
  base: string,
  execute: Execute,
): Promise<PlaywrightSelection> {
  const hasLock = paths.includes("bun.lock");
  const paired = paths.includes("turbo.json") && paths.includes("package.json");
  if ((!paired && !hasLock) || !/^[a-f\d]{40}$/u.test(base)) {
    return selectPlaywrightTargets(paths, root);
  }

  try {
    const scoped = new Set(paths);
    if (paired) {
      if (!(await isolatedGates(execute, base)))
        return await selectPlaywrightTargets(paths, root);
      scoped.delete("package.json");
      scoped.delete("turbo.json");
    }

    const packages = await loadWorkspaces(root);
    let scoutInstall: string | undefined;
    if (hasLock) {
      const [before, after] = await readPair(execute, base, "bun.lock");
      const owner = privateLockOwner(before, after);
      if (
        !owner ||
        !scoped.has(`${owner.dir}/package.json`) ||
        packages.get(owner.name)?.dir !== `${owner.dir}/` ||
        dependencyClosure("@shepherdjerred/root-scripts", packages).has(
          owner.name,
        )
      ) {
        return await selectPlaywrightTargets(paths, root);
      }
      scoped.delete("bun.lock");
      // The Scout runner installs its parent workspace in addition to the
      // two selected projects. Include it when its install graph changes.
      if (dependencyClosure("scout-for-lol", packages).has(owner.name)) {
        scoutInstall = owner.name;
      }
    }

    return await selectPlaywrightTargets(
      [...scoped],
      root,
      packages,
      scoutInstall,
    );
  } catch {
    return allPlaywrightTargets("unable to prove the scope of browser inputs");
  }
}

export async function compareBrowserBuild({
  paths,
  root,
  base,
  env,
  execute,
}: {
  readonly paths: readonly string[];
  readonly root: string;
  readonly base: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly execute: Execute;
}) {
  if (
    env["CI_PIPELINE_EVENT"] === undefined &&
    env["BUN_INSTALL_LOCK_MODE"] === "local"
  ) {
    return {
      base,
      changedPaths: paths,
      selection: await selectBrowserComparison(paths, root, base, execute),
    };
  }
  const release = await selectPlaywrightTargets(paths, root);
  const browserBase = await newerBrowserBase(base, env, execute);
  if (browserBase === null)
    return { base, changedPaths: paths, selection: release };
  const browserPaths = await browserChangedPaths(browserBase, execute);
  const selection = withReleaseSites(
    await selectBrowserComparison(browserPaths, root, browserBase, execute),
    release,
  );
  console.log(
    `Browser base ${browserBase} selected ${selection.targets.length.toString()} targets, release base ${base} selected ${release.targets.length.toString()}`,
  );
  return {
    base: browserBase,
    changedPaths: browserPaths,
    selection,
  };
}
