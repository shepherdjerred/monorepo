import { submitProducer } from "../../../scripts/lib/merge/producer.ts";
import { run } from "../../../scripts/lib/run.ts";
import type { CiImageDefinition } from "./build-ci-image-core.ts";
import type { CiImagePinState } from "./update-ci-image-pin-core.ts";
import {
  readMaintenancePr,
  assertDraftUnchanged,
  deferReadyMaintenancePr,
  type MaintenancePr,
} from "../../../scripts/lib/maintenance-pr.ts";

export const MONOREPO_REPO = "shepherdjerred/monorepo";

export type CiImagePinGithubDeps = {
  readonly run?: typeof run;
  readonly submitProducer?: typeof submitProducer;
};

async function enableAutoMerge(
  prNumber: string,
  env: Record<string, string>,
  headSha: string,
  deps?: CiImagePinGithubDeps,
): Promise<void> {
  const exec = deps?.run ?? run;
  const submit = deps?.submitProducer ?? submitProducer;
  if (
    await submit({
      producer: "ci-image-pin",
      pr: prNumber,
      githubToken: env["GH_TOKEN"],
      headSha,
    })
  )
    return;
  await exec(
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

/**
 * Defer to a ready promotion PR, first making sure it can land on its own. A
 * run that stopped between `gh pr create` and enabling auto-merge leaves a
 * ready PR that would otherwise freeze every later candidate indefinitely.
 */
export async function deferReadyPromotion(
  pr: MaintenancePr | undefined,
  env: Record<string, string>,
  deps?: CiImagePinGithubDeps,
): Promise<boolean> {
  if (pr?.isDraft !== false) return false;
  const exec = deps?.run ?? run;
  const prNumber = pr.number.toString();
  const viewed = await exec(
    [
      "gh",
      "pr",
      "view",
      "--repo",
      MONOREPO_REPO,
      prNumber,
      "--json",
      "autoMergeRequest",
      "-q",
      ".autoMergeRequest != null",
    ],
    { env, capture: true },
  );
  if (viewed.stdout.trim() !== "true")
    await enableAutoMerge(prNumber, env, pr.headRefOid, deps);
  return deferReadyMaintenancePr(pr);
}

/**
 * Push `state` to the promotion branch and keep its pull request on
 * auto-merge. Returns the state the branch now carries, or undefined when a
 * promotion that became ready meanwhile deferred the write.
 */
export async function openOrUpdatePullRequest(options: {
  readonly cloneDir: string;
  readonly definition: CiImageDefinition;
  readonly state: CiImagePinState;
  readonly env: Record<string, string>;
  readonly expectedRemoteSha: string | undefined;
  readonly deps?: CiImagePinGithubDeps;
}): Promise<CiImagePinState | undefined> {
  const {
    cloneDir,
    definition,
    state,
    env,
    expectedRemoteSha = "",
    deps,
  } = options;
  const exec = deps?.run ?? run;
  const currentPr = await readMaintenancePr(definition.branch, env, exec);
  if (await deferReadyPromotion(currentPr, env, deps)) return undefined;
  assertDraftUnchanged(currentPr, expectedRemoteSha || undefined);
  await exec(
    [
      "git",
      "-C",
      cloneDir,
      "push",
      `--force-with-lease=refs/heads/${definition.branch}:${expectedRemoteSha}`,
      "-u",
      "origin",
      definition.branch,
    ],
    { env },
  );
  const listed = await exec(
    [
      "gh",
      "pr",
      "list",
      "--repo",
      MONOREPO_REPO,
      "--head",
      definition.branch,
      "--state",
      "open",
      "--json",
      "number",
      "-q",
      ".[0].number // empty",
    ],
    { env, capture: true },
  );
  let prNumber = listed.stdout.trim();
  if (prNumber === "") {
    await exec(
      [
        "gh",
        "pr",
        "create",
        "--repo",
        MONOREPO_REPO,
        "--base",
        "main",
        "--head",
        definition.branch,
        "--title",
        `chore(ci): promote ${definition.name} candidate`,
        "--body",
        [
          `Promotes ${definition.name} build ${state.buildNumber.toString()} by immutable digest.`,
          "",
          "Full PR CI exercises this candidate digest before auto-merge. Maintenance defers newer candidates until this PR merges or closes.",
        ].join("\n"),
      ],
      { env },
    );
    const viewed = await exec(
      [
        "gh",
        "pr",
        "view",
        "--repo",
        MONOREPO_REPO,
        definition.branch,
        "--json",
        "number",
        "-q",
        ".number",
      ],
      { env, capture: true },
    );
    prNumber = viewed.stdout.trim();
  }
  if (!/^\d+$/.test(prNumber)) {
    throw new Error("CI image pin PR number is invalid");
  }
  // A stale toolchain image makes every CI step install the missing tools at
  // runtime, onto the CI node's OS disk, until the promotion lands. Required
  // checks still gate the merge; a red promotion stays open and defers later
  // candidates until it is fixed or closed.
  const commit = await exec(["git", "-C", cloneDir, "rev-parse", "HEAD"], {
    env,
    capture: true,
  });
  await enableAutoMerge(prNumber, env, commit.stdout.trim(), deps);
  return state;
}

/**
 * Neutralize a still-open pin promotion before skipping a build. When the
 * latest candidate restores runtime content to the current pin, any open
 * promotion PR on the pending branch is stale: it proposes an older or
 * superseded digest and, with auto-merge already enabled, would otherwise
 * merge it despite this build deciding no promotion is warranted. Closing the
 * PR cancels its auto-merge; deleting its branch leaves the next promotion a
 * clean slate.
 */
export async function retireStalePromotion(options: {
  readonly cloneDir: string;
  readonly definition: CiImageDefinition;
  readonly env: Record<string, string>;
  readonly deps?: CiImagePinGithubDeps;
}): Promise<void> {
  const { cloneDir, definition, env, deps } = options;
  const exec = deps?.run ?? run;
  const currentPr = await readMaintenancePr(definition.branch, env, exec);
  if (await deferReadyPromotion(currentPr, env, deps)) return;
  assertDraftUnchanged(currentPr);
  const listed = await exec(
    [
      "gh",
      "pr",
      "list",
      "--repo",
      MONOREPO_REPO,
      "--head",
      definition.branch,
      "--state",
      "open",
      "--json",
      "number",
      "-q",
      ".[0].number // empty",
    ],
    { env, capture: true },
  );
  const prNumber = listed.stdout.trim();
  if (!/^\d+$/.test(prNumber)) {
    return;
  }
  await exec(
    [
      "gh",
      "pr",
      "close",
      "--repo",
      MONOREPO_REPO,
      prNumber,
      "--comment",
      `Superseded: the latest ${definition.name} build restored runtime content to the current pin, so this pending promotion is stale.`,
    ],
    { env },
  );
  await exec(
    ["git", "-C", cloneDir, "push", "origin", "--delete", definition.branch],
    { env },
  );
}
