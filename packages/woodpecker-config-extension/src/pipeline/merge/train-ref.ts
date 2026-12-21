import type { Pipeline } from "#src/schemas.ts";

const SHA_RE = /^[a-f0-9]{40}$/u;

export const MERGE_TRAIN_BRANCH_PREFIX = "merge-train/";
export const MERGE_TRAIN_STAGING_PREFIX = "merge-train-staging/";
export const MERGE_TRAIN_BRANCH_RE =
  /^merge-train\/(?<id>MT-[1-9]\d*)-a(?<attempt>[1-9]\d*)$/u;
const MERGE_TRAIN_STAGING_RE =
  /^merge-train-staging\/MT-[1-9]\d*-a(?<attempt>[1-9]\d*)$/u;

export function parseMergeTrainBranch(
  branch: string,
): { readonly id: string; readonly attempt: number } | undefined {
  const match = MERGE_TRAIN_BRANCH_RE.exec(branch);
  const id = match?.groups?.["id"];
  const rawAttempt = match?.groups?.["attempt"];
  if (id === undefined || rawAttempt === undefined) return undefined;
  const attempt = Number(rawAttempt);
  if (!Number.isSafeInteger(attempt) || attempt < 1) return undefined;
  return { id, attempt };
}

export function isMergeTrainRef(
  pipeline: Pick<Pipeline, "branch" | "ref">,
): boolean {
  return (
    pipeline.branch.startsWith(MERGE_TRAIN_BRANCH_PREFIX) ||
    pipeline.ref.startsWith(`refs/heads/${MERGE_TRAIN_BRANCH_PREFIX}`)
  );
}

export function isMergeTrainStagingBranch(branch: string): boolean {
  const match = MERGE_TRAIN_STAGING_RE.exec(branch);
  const rawAttempt = match?.groups?.["attempt"];
  if (rawAttempt === undefined) return false;
  const attempt = Number(rawAttempt);
  return Number.isSafeInteger(attempt) && attempt >= 1;
}

export function isMergeTrainStagingRef(
  pipeline: Pick<Pipeline, "branch" | "ref">,
): boolean {
  return (
    pipeline.branch.startsWith(MERGE_TRAIN_STAGING_PREFIX) ||
    pipeline.ref.startsWith(`refs/heads/${MERGE_TRAIN_STAGING_PREFIX}`)
  );
}

/**
 * Unshallow the merge-train commit by one parent so `baseSha` is an ancestor
 * of `HEAD` inside shallow source-cache checkouts, and assert the parent SHA.
 */
export function mergeTrainBaseCommands(baseSha: string): string[] {
  if (!SHA_RE.test(baseSha)) {
    throw new Error("Invalid merge-train base SHA");
  }
  return [
    'git fetch --no-tags --depth=2 origin "$CI_COMMIT_SHA"',
    `test "$(git rev-parse HEAD^)" = ${baseSha}`,
    `export CI_CHANGED_BASE=${baseSha}`,
  ];
}
