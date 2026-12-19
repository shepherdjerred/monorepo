/**
 * Plugin-repo side of a publish: finding the latest release, deciding whether
 * the built artifacts already match it, and pushing artifacts plus a GitHub
 * release to the plugin repository.
 */

import {
  run,
  runAllowExit,
  tmpBase,
} from "@shepherdjerred/root-scripts/lib/run.ts";

import { log } from "./publish-log.ts";
import {
  SEMVER_PATTERN,
  manifestsMatchIgnoringVersion,
  nextPatchVersion,
  readManifestMetadata,
  updateVersionsJson,
} from "./publish-manifest.ts";

const ARTIFACTS = ["main.js", "manifest.json", "styles.css"] as const;

type Env = Record<string, string>;

/** Release tags of the plugin repo, newest first. */
async function releaseTags(
  pluginRepo: string,
  limit: number,
  env: Env,
): Promise<string[]> {
  const list = await run(
    [
      "gh",
      "release",
      "list",
      "--repo",
      pluginRepo,
      "--limit",
      limit.toString(),
      "--json",
      "tagName",
      "--jq",
      ".[].tagName",
    ],
    { env, capture: true },
  );
  return list.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/**
 * Compute the next version: the latest semver release tag on the plugin repo
 * +1 patch, falling back to the built manifest's version when the repo has no
 * releases. Mirrors the old shell (`gh release list ... | grep semver | head`).
 */
export async function computeNextVersion(
  pluginRepo: string,
  manifestVersion: string,
  env: Env,
): Promise<string> {
  const tags = await releaseTags(pluginRepo, 50, env);
  const latest = tags.find((tag) => SEMVER_PATTERN.test(tag));
  return nextPatchVersion(latest ?? manifestVersion);
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

/** True when main.js and styles.css are byte-identical to the downloaded release. */
async function assetsMatch(
  pkgRoot: string,
  downloadDir: string,
): Promise<boolean> {
  for (const name of ["main.js", "styles.css"]) {
    const built = Bun.file(`${pkgRoot}/${name}`);
    const released = Bun.file(`${downloadDir}/${name}`);
    if (!(await built.exists()) || !(await released.exists())) {
      return false;
    }
    const [builtBytes, releasedBytes] = await Promise.all([
      built.bytes(),
      released.bytes(),
    ]);
    if (!bytesEqual(builtBytes, releasedBytes)) {
      return false;
    }
  }
  return true;
}

async function manifestMatches(
  pkgRoot: string,
  downloadDir: string,
): Promise<boolean> {
  const [built, released] = await Promise.all([
    readManifestMetadata(`${pkgRoot}/manifest.json`),
    readManifestMetadata(`${downloadDir}/manifest.json`),
  ]);
  return manifestsMatchIgnoringVersion(built.data, released.data);
}

/**
 * The latest release's tag when the freshly-built plugin artifacts are
 * byte-identical to its assets (manifest.json excluded — it embeds the
 * version), else null. A repo with no releases yet returns null so the first
 * release still cuts. Returning the tag (not just a bool) lets the caller
 * resume an interrupted commit-back for exactly the published version.
 */
export async function matchingLatestReleaseTag(
  pkgRoot: string,
  pluginRepo: string,
  env: Env,
): Promise<string | null> {
  const [tag] = await releaseTags(pluginRepo, 1, env);
  if (tag === undefined) {
    return null;
  }

  const downloadDir = `${tmpBase()}/cooklang-latest-release-${Date.now().toString()}`;
  try {
    await run(
      [
        "gh",
        "release",
        "download",
        "--repo",
        pluginRepo,
        tag,
        "--pattern",
        "main.js",
        "--pattern",
        "styles.css",
        "--pattern",
        "manifest.json",
        "--dir",
        downloadDir,
      ],
      { env },
    );
    if (
      !(await assetsMatch(pkgRoot, downloadDir)) ||
      !(await manifestMatches(pkgRoot, downloadDir))
    ) {
      return null;
    }
    log(`latest release ${tag} matches the built artifacts`);
    return tag;
  } finally {
    // rm -rf is a no-op on a nonexistent dir (Bun.file().exists() is
    // file-only and would never fire for a directory).
    await Bun.$`rm -rf ${downloadDir}`.quiet();
  }
}

export type ArtifactPublication = {
  pkgRoot: string;
  pluginRepo: string;
  newVersion: string;
  minAppVersion: string;
  env: Env;
};

/** Commit and push the staged artifacts unless they match the plugin repo's main. */
async function commitStagedArtifacts(
  cloneDir: string,
  newVersion: string,
  env: Env,
): Promise<void> {
  const git = (args: string[]) =>
    run(["git", "-C", cloneDir, ...args], { env });
  const artifactDiff = await runAllowExit(
    ["git", "-C", cloneDir, "diff", "--cached", "--quiet"],
    { env },
  );
  if (artifactDiff.exitCode === 1) {
    await git([
      "commit",
      "-m",
      `release: v${newVersion}`,
      "-m",
      "Auto-Generated: ci-bot",
    ]);
    await git(["push", "origin", "HEAD:main"]);
  } else if (artifactDiff.exitCode !== 0) {
    throw new Error(`git diff failed: ${artifactDiff.stderr}`);
  }
}

/**
 * Cut the GitHub release unless it already exists. Querying the latest tag
 * keeps "no release" distinct from an authentication/network failure: `run`
 * propagates the latter instead of treating every nonzero `gh release view` as
 * absent.
 */
async function cutRelease(publication: ArtifactPublication): Promise<void> {
  const { pkgRoot, pluginRepo, newVersion, env } = publication;
  const [latest] = await releaseTags(pluginRepo, 1, env);
  if (latest === newVersion) {
    return;
  }
  await run(
    [
      "gh",
      "release",
      "create",
      newVersion,
      ...ARTIFACTS.map((name) => `${pkgRoot}/${name}`),
      "--repo",
      pluginRepo,
      "--title",
      `v${newVersion}`,
      "--generate-notes",
    ],
    { env },
  );
}

/**
 * Clone the plugin repo, copy the built artifacts, commit + push them, update
 * versions.json on a compatibility-boundary change, and cut a release.
 */
export async function publishArtifacts(
  publication: ArtifactPublication,
): Promise<void> {
  const { pkgRoot, pluginRepo, newVersion, minAppVersion, env } = publication;
  const cloneDir = `${tmpBase()}/cooklang-plugin-${Date.now().toString()}`;
  try {
    await run(
      ["git", "clone", `https://github.com/${pluginRepo}.git`, cloneDir],
      { env },
    );
    const git = (args: string[]) =>
      run(["git", "-C", cloneDir, ...args], { env });
    await git(["config", "user.email", "ci@sjer.red"]);
    await git(["config", "user.name", "CI Bot"]);

    for (const name of ARTIFACTS) {
      await run(["cp", `${pkgRoot}/${name}`, `${cloneDir}/${name}`]);
    }

    // versions.json: only add an entry when the compatibility boundary changes.
    await updateVersionsJson({
      gitDir: cloneDir,
      versionsRel: "versions.json",
      newVersion,
      minAppVersion,
      env,
    });

    await git(["add", ...ARTIFACTS]);
    await commitStagedArtifacts(cloneDir, newVersion, env);
    await cutRelease(publication);
  } finally {
    await Bun.$`rm -rf ${cloneDir}`.quiet();
  }
}
