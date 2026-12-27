/**
 * Monorepo side of a publish: open or refresh an auto-merge pull request that
 * bumps the cooklang plugin manifest to the released version.
 */

import { rm } from "node:fs/promises";

import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import { asRecord } from "@shepherdjerred/root-scripts/lib/json.ts";
import {
  run,
  runAllowExit,
  tmpBase,
  type RunResult,
} from "@shepherdjerred/root-scripts/lib/run.ts";

import { log } from "./publish-log.ts";
import { updateVersionsJson } from "./publish-manifest.ts";

export const MONOREPO_REPO = "shepherdjerred/monorepo";
const MONOREPO_WRITE_URL = `https://github.com/${MONOREPO_REPO}.git`;
const COOKLANG_VERSION_BUMP_BRANCH = "chore/cooklang-version-bump-pending";
const MANIFEST_REL = "packages/cooklang-for-obsidian/manifest.json";
const VERSIONS_REL = "packages/cooklang-for-obsidian/versions.json";

type Env = Record<string, string>;
type Git = (args: string[]) => Promise<RunResult>;

/**
 * Whether a `git diff --quiet` is clean. Exit 0 is clean, 1 is dirty, anything
 * else means git could not compare, which must not read as either.
 */
async function diffIsClean(
  cloneDir: string,
  diffArgs: string[],
  what: string,
  env: Env,
): Promise<boolean> {
  const diff = await runAllowExit(
    ["git", "-C", cloneDir, "diff", "--quiet", ...diffArgs],
    { env },
  );
  if (diff.exitCode !== 0 && diff.exitCode !== 1) {
    throw new Error(`could not inspect ${what}`);
  }
  return diff.exitCode === 0;
}

/** Check out the pending bump branch, resuming it when it already exists. */
async function checkoutBumpBranch(
  cloneDir: string,
  git: Git,
  env: Env,
): Promise<boolean> {
  const branchLookup = await runAllowExit(
    [
      "git",
      "-C",
      cloneDir,
      "ls-remote",
      "--exit-code",
      "--heads",
      "origin",
      COOKLANG_VERSION_BUMP_BRANCH,
    ],
    { env, capture: true },
  );
  if (branchLookup.exitCode !== 0 && branchLookup.exitCode !== 2) {
    throw new Error(
      `could not inspect cooklang bump branch: ${branchLookup.stderr}`,
    );
  }

  await git(["fetch", "origin", "main:refs/remotes/origin/main"]);
  if (branchLookup.exitCode === 0) {
    await git([
      "fetch",
      "origin",
      `${COOKLANG_VERSION_BUMP_BRANCH}:${COOKLANG_VERSION_BUMP_BRANCH}`,
    ]);
    await git(["checkout", COOKLANG_VERSION_BUMP_BRANCH]);
    return true;
  }
  await git(["checkout", "-b", COOKLANG_VERSION_BUMP_BRANCH, "origin/main"]);
  return false;
}

type BumpStatus = "changed" | "unchanged" | "empty";

/**
 * Write the released version into the monorepo manifest and versions.json, and
 * commit it. Avoids rebasing or force-pushing an already-queued bump branch
 * when the target version is unchanged, which would invalidate its frozen head
 * in the Merge Queue and trigger a 409 on re-submission.
 */
async function commitVersionBump(
  cloneDir: string,
  git: Git,
  release: { version: string; minAppVersion: string; existedOnOrigin: boolean },
  env: Env,
): Promise<BumpStatus> {
  const manifestAbs = `${cloneDir}/${MANIFEST_REL}`;
  const manifest = asRecord(await Bun.file(manifestAbs).json());
  if (manifest === null) {
    throw new Error(`${manifestAbs} is not an object`);
  }
  manifest["version"] = release.version;
  await Bun.write(manifestAbs, JSON.stringify(manifest, null, 2) + "\n");

  await updateVersionsJson({
    gitDir: cloneDir,
    versionsRel: VERSIONS_REL,
    newVersion: release.version,
    minAppVersion: release.minAppVersion,
    env,
  });
  await git(["add", MANIFEST_REL]);

  if (
    !(await diffIsClean(cloneDir, ["--cached"], "cooklang staged diff", env))
  ) {
    await git([
      "commit",
      "-m",
      `chore(cooklang): bump to v${release.version}`,
      "-m",
      "Auto-Generated: ci-bot",
    ]);
    if (release.existedOnOrigin) {
      await git(["rebase", "origin/main"]);
    }
    return "changed";
  }
  log("No cooklang version changes to commit");
  const pendingBranchClean = await diffIsClean(
    cloneDir,
    ["origin/main...HEAD"],
    "cooklang pending branch diff",
    env,
  );
  if (pendingBranchClean) {
    log("No cooklang changes and pending branch has no diff");
    return "empty";
  }
  return "unchanged";
}

/** The open bump PR's number, creating the PR when none is open. */
async function ensureBumpPullRequest(env: Env): Promise<string> {
  const prList = await run(
    [
      "gh",
      "pr",
      "list",
      "--repo",
      MONOREPO_REPO,
      "--head",
      COOKLANG_VERSION_BUMP_BRANCH,
      "--state",
      "open",
      "--json",
      "number",
      "-q",
      ".[0].number // empty",
    ],
    { env, capture: true },
  );
  let prNumber = prList.stdout.trim();
  if (prNumber === "") {
    await run(
      [
        "gh",
        "pr",
        "create",
        "--repo",
        MONOREPO_REPO,
        "--base",
        "main",
        "--head",
        COOKLANG_VERSION_BUMP_BRANCH,
        "--title",
        "chore(cooklang): bump plugin manifest version",
        "--body",
        "Auto-generated cooklang manifest version bump",
      ],
      { env },
    );
    const created = await run(
      [
        "gh",
        "pr",
        "view",
        "--repo",
        MONOREPO_REPO,
        COOKLANG_VERSION_BUMP_BRANCH,
        "--json",
        "number",
        "-q",
        ".number",
      ],
      { env, capture: true },
    );
    prNumber = created.stdout.trim();
  }
  if (prNumber === "") {
    throw new Error("cooklang version commit-back PR number is empty");
  }
  return prNumber;
}

/**
 * Turn on squash auto-merge. GitHub refuses it on a draft PR, and this may
 * reuse a pre-existing open PR for the branch that someone left as a draft
 * (build 5636), so mark it ready first.
 */
async function enableAutoMerge(
  prNumber: string,
  env: Env,
  headSha: string,
): Promise<void> {
  const draftState = await run(
    [
      "gh",
      "pr",
      "view",
      "--repo",
      MONOREPO_REPO,
      prNumber,
      "--json",
      "isDraft",
      "-q",
      ".isDraft",
    ],
    { env, capture: true },
  );
  if (draftState.stdout.trim() === "true") {
    await run(["gh", "pr", "ready", "--repo", MONOREPO_REPO, prNumber], {
      env,
    });
  }
  if (
    await submitProducer({
      producer: "cooklang-release",
      pr: prNumber,
      githubToken: env["GH_TOKEN"],
      headSha,
    })
  )
    return;
  await run(
    [
      "gh",
      "pr",
      "merge",
      "--repo",
      MONOREPO_REPO,
      prNumber,
      "--auto",
      "--squash",
    ],
    { env },
  );
}

/** Open/refresh an auto-merge PR bumping the monorepo cooklang manifest. */
export async function cooklangCommitBack(
  version: string,
  minAppVersion: string,
  env: Env,
): Promise<void> {
  const cloneDir = `${tmpBase()}/monorepo-cooklang-bump-${Date.now().toString()}`;
  await run(["git", "clone", MONOREPO_WRITE_URL, cloneDir], { env });
  const git: Git = (args) => run(["git", "-C", cloneDir, ...args], { env });
  try {
    await git(["config", "user.email", "ci@sjer.red"]);
    await git(["config", "user.name", "CI Bot"]);
    const existedOnOrigin = await checkoutBumpBranch(cloneDir, git, env);
    const bumpStatus = await commitVersionBump(
      cloneDir,
      git,
      { version, minAppVersion, existedOnOrigin },
      env,
    );
    if (bumpStatus === "empty") {
      return;
    }

    if (bumpStatus === "changed") {
      await git([
        "push",
        "--force-with-lease",
        "-u",
        "origin",
        COOKLANG_VERSION_BUMP_BRANCH,
      ]);
    }
    const prNumber = await ensureBumpPullRequest(env);
    const head = await run(["git", "-C", cloneDir, "rev-parse", "HEAD"], {
      env,
      capture: true,
    });
    await enableAutoMerge(prNumber, env, head.stdout.trim());
    log(`opened/updated cooklang bump PR #${prNumber}`);
  } finally {
    await rm(cloneDir, { recursive: true, force: true });
  }
}
