import nodePath from "node:path";
import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { botCloneCacheDir } from "#activities/bot-clone.ts";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import {
  isBunManifestTarget,
  RankedBunIntegrityError,
} from "#activities/renovate/bundle-bun.ts";
import { cleanIgnoredAgentArtifacts } from "#activities/renovate/bundle-sandbox.ts";
import {
  inspectProposedRenovateBundle,
  type ProposedBundleEvidence,
} from "#activities/renovate/bundle-verify.ts";
import { replaceManifestPins, targetsByFile } from "./pins.ts";

export const LOCK_COMMAND = [
  "bun",
  "install",
  "--lockfile-only",
  "--ignore-scripts",
] as const;

/** The ranked declaration, rewritten from its range to its exact version. */
function exactPin(target: RenovateTarget): RenovateTarget[] {
  const { targetValue, targetVersion } = target;
  if (targetVersion === null || !isBunManifestTarget(target)) return [];
  // Aliases keep their `npm:package@` prefix.
  const range = targetValue.startsWith("npm:")
    ? targetValue.lastIndexOf("@") + 1
    : 0;
  return [
    {
      ...target,
      currentValue: targetValue,
      targetValue: `${targetValue.slice(0, range)}${targetVersion}`,
    },
  ];
}

/**
 * Regenerate `bun.lock` from the base lockfile so each ranked range resolves to
 * its ranked version. Bun picks the newest release a new range admits, but it
 * keeps a locked version that still satisfies one. Lock the exact versions
 * first, then restore the ranked ranges and let Bun rewrite only the specifiers.
 */
export async function lockRankedBunVersions(
  repo: {
    readonly repoDir: string;
    readonly tempDir: string;
    readonly baseSha: string;
    readonly commandRunner: GitCommandRunner;
  },
  targets: readonly RenovateTarget[],
): Promise<void> {
  const { repoDir, commandRunner } = repo;
  // An ignored `.npmrc` or `.env` from the agent must not steer this resolution.
  await cleanIgnoredAgentArtifacts(repo);
  const manifests = await Promise.all(
    [...targetsByFile(targets.flatMap((target) => exactPin(target)))].map(
      async ([file, pins]) => {
        const path = nodePath.join(repoDir, file);
        const ranked = await Bun.file(path).text();
        return { path, ranked, exact: replaceManifestPins(ranked, pins) };
      },
    ),
  );
  const lock = async () => {
    await commandRunner([...LOCK_COMMAND], {
      cwd: repoDir,
      env: { BUN_INSTALL_CACHE_DIR: botCloneCacheDir(repoDir) },
    });
  };
  await Bun.write(
    `${repoDir}/bun.lock`,
    await commandRunner(["git", "show", `${repo.baseSha}:bun.lock`], {
      cwd: repoDir,
      trimStdout: false,
    }),
  );
  try {
    for (const { path, exact } of manifests) await Bun.write(path, exact);
    await lock();
  } finally {
    for (const { path, ranked } of manifests) await Bun.write(path, ranked);
  }
  await lock();
}

/**
 * Inspect the agent's proposal, relocking the ranked versions once if the agent
 * let a range drift. The path and pin checks run before and after the relock.
 */
export async function prepareProposedRenovateBundle(
  input: Parameters<typeof inspectProposedRenovateBundle>[0],
): Promise<ProposedBundleEvidence> {
  try {
    return await inspectProposedRenovateBundle(input);
  } catch (error: unknown) {
    if (!(error instanceof RankedBunIntegrityError)) throw error;
  }
  await lockRankedBunVersions(
    input,
    input.candidates.flatMap((candidate) => candidate.targets),
  );
  return await inspectProposedRenovateBundle(input);
}
