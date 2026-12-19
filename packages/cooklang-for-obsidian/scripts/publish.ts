#!/usr/bin/env bun
/**
 * Build the cooklang-for-obsidian plugin, publish it to the external plugin
 * repository, and bump the monorepo manifest to track the release.
 *
 * Three stages:
 *  - build    — `bun run build` to produce main.js / manifest.json / styles.css
 *  - publish  — compute next patch version, commit the three plugin files to the
 *               plugin repo main, update versions.json on a compatibility-boundary
 *               change, and cut a bare-version GitHub release
 *  - bump     — open/refresh an auto-merge PR bumping
 *               packages/cooklang-for-obsidian/manifest.json
 *
 * Usage:
 *   bun scripts/publish.ts [--plugin-repo <owner/repo>] [--dry-run]
 *
 * Env: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY
 */

import { setupGitAuth } from "@shepherdjerred/root-scripts/lib/github-auth.ts";
import { run } from "@shepherdjerred/root-scripts/lib/run.ts";

import { MONOREPO_REPO, cooklangCommitBack } from "./publish-commit-back.ts";
import { fail, log } from "./publish-log.ts";
import {
  readManifestMetadata,
  type ManifestMetadata,
} from "./publish-manifest.ts";
import {
  computeNextVersion,
  matchingLatestReleaseTag,
  publishArtifacts,
} from "./publish-release.ts";

const DEFAULT_PLUGIN_REPO = "shepherdjerred/cooklang-for-obsidian";
const GITHUB_REPO_SLUG_PATTERN = /^[\w.-]+\/[\w.-]+$/;
const USAGE =
  "Usage: bun scripts/publish.ts [--plugin-repo <owner/repo>] [--dry-run]";

type Env = Record<string, string>;

/** cooklang package root = one level up from this script. */
function packageRoot(): string {
  return new URL("..", import.meta.url).pathname.replace(/\/$/, "");
}
/** Repo root = three levels up from this script. */
function repoRoot(): string {
  return new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
}

function validateRepoSlug(repo: string): string {
  if (!GITHUB_REPO_SLUG_PATTERN.test(repo)) {
    throw new Error(`Plugin repo must be a GitHub owner/repo slug: ${repo}`);
  }
  return repo;
}

function parseArguments(argv: string[]): {
  dryRun: boolean;
  pluginRepo: string;
} {
  if (argv.includes("--help") || argv.includes("-h")) {
    return fail(USAGE);
  }
  const repoIdx = argv.indexOf("--plugin-repo");
  return {
    dryRun: argv.includes("--dry-run"),
    pluginRepo: validateRepoSlug(
      repoIdx === -1 ? DEFAULT_PLUGIN_REPO : (argv[repoIdx + 1] ?? ""),
    ),
  };
}

type PublishContext = {
  pkgRoot: string;
  pluginRepo: string;
  built: ManifestMetadata;
  env: Env;
};

/**
 * Idempotence gate: the static pipeline runs this step on EVERY main build
 * (the old CI's change detection is gone), so without this check each build
 * cuts a new patch release whose commit-back PR triggers the next build — an
 * infinite release loop (1.0.45→46→47 on 2026-07-16, all byte-identical). The
 * build is deterministic (verified: consecutive releases' assets are
 * byte-identical), so skip when the built artifacts match the latest release's.
 *
 * The publish lane runs under the pipeline's shared retry anchor. A retryable
 * interruption AFTER the release is cut but BEFORE the monorepo manifest
 * commit-back lands would, on retry, hit this gate and return — leaving the
 * manifest permanently stale. So resume the commit-back for the published tag
 * before returning. Only act when the manifest is actually behind (the common
 * case is in sync, and this avoids cloning the monorepo on every no-op build);
 * cooklangCommitBack is itself idempotent (no push / no PR when nothing
 * differs).
 *
 * Returns true when the built plugin matches the latest release, so there is
 * nothing new to publish.
 */
async function alreadyPublished(context: PublishContext): Promise<boolean> {
  const { pkgRoot, pluginRepo, built, env } = context;
  const matchedTag = await matchingLatestReleaseTag(pkgRoot, pluginRepo, env);
  if (matchedTag === null) {
    return false;
  }
  if (built.version === matchedTag) {
    log(
      `--- built plugin is byte-identical to the latest release ${matchedTag} and the manifest already tracks it; nothing to publish`,
    );
    return true;
  }
  log(
    `--- built plugin matches release ${matchedTag} but the monorepo manifest is at ${built.version}; resuming the commit-back`,
  );
  await cooklangCommitBack(matchedTag, built.minAppVersion, env);
  log(
    `--- resumed cooklang commit-back to v${matchedTag}; nothing new to publish`,
  );
  return true;
}

/** Release the built plugin as the next patch version and bump the monorepo manifest. */
async function publishNewRelease(context: PublishContext): Promise<void> {
  const { pkgRoot, pluginRepo, built, env } = context;
  const newVersion = await computeNextVersion(pluginRepo, built.version, env);
  log(`cooklang plugin: ${built.version} -> ${newVersion}`);

  // Rewrite the built manifest with the new version, then publish it.
  await Bun.write(
    `${pkgRoot}/manifest.json`,
    JSON.stringify({ ...built.data, version: newVersion }, null, 2) + "\n",
  );
  await publishArtifacts({
    pkgRoot,
    pluginRepo,
    newVersion,
    minAppVersion: built.minAppVersion,
    env,
  });

  // Commit-back: bump packages/cooklang-for-obsidian/manifest.json in the
  // monorepo via an auto-merge PR.
  await cooklangCommitBack(newVersion, built.minAppVersion, env);
  log(`--- published cooklang plugin v${newVersion}`);
}

async function main(): Promise<void> {
  const { dryRun, pluginRepo } = parseArguments(Bun.argv.slice(2));
  const pkgRoot = packageRoot();

  // 1. Build plugin artifacts (main.js / manifest.json / styles.css).
  log(`--- build cooklang-for-obsidian${dryRun ? " (dry run)" : ""}`);
  if (dryRun) {
    log("DRYRUN: would run `bun run build` in packages/cooklang-for-obsidian");
  } else {
    await run(["bun", "run", "build"], { cwd: pkgRoot });
  }

  // The build writes an updated manifest.json in the package root.
  const built = await readManifestMetadata(`${pkgRoot}/manifest.json`);

  if (dryRun) {
    // Without creds we cannot query the plugin repo's releases; report the plan.
    log(
      `DRYRUN: would compute next patch version from ${pluginRepo} releases ` +
        `(fallback ${built.version}), commit main.js/manifest.json/styles.css ` +
        `to ${pluginRepo}@main, cut a GitHub release, and open an auto-merge PR ` +
        `bumping packages/cooklang-for-obsidian/manifest.json on ${MONOREPO_REPO}.`,
    );
    return;
  }

  const auth = await setupGitAuth(repoRoot());
  const context = { pkgRoot, pluginRepo, built, env: auth.env };
  try {
    if (!(await alreadyPublished(context))) {
      await publishNewRelease(context);
    }
  } finally {
    await auth.cleanup();
  }
}

if (import.meta.main) {
  await main();
}
