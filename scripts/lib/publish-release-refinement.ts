import { readMaintenancePr, assertDraftUnchanged } from "./maintenance-pr.ts";
import { run } from "./run.ts";

const branch = "release-please--branches--main";
const repository = "shepherdjerred/monorepo";
const DEFAULT_POST_PUSH_POLL_ATTEMPTS = 10;
const DEFAULT_POST_PUSH_POLL_DELAY_MS = 1000;

export type PublishReleaseRefinementOptions = {
  sleep?: (ms: number) => Promise<void>;
  postPushPollAttempts?: number;
  postPushPollDelayMs?: number;
};

async function defaultSleep(ms: number): Promise<void> {
  await Bun.sleep(ms);
}

async function waitForPushedPrHead(
  input: {
    currentNumber: number;
    previousHead: string;
    pushedSha: string;
    env: Record<string, string>;
    attempts: number;
    delayMs: number;
  },
  execute: typeof run,
  sleep: (ms: number) => Promise<void>,
): Promise<"ready-to-edit" | "deferred"> {
  let lastHead: string | undefined;
  for (let attempt = 0; attempt < input.attempts; attempt += 1) {
    const after = await readMaintenancePr(branch, input.env, execute);
    if (after?.number !== input.currentNumber) {
      throw new Error("Release PR identity changed during publication");
    }
    if (!after.isDraft) {
      return "deferred";
    }
    if (after.headRefOid === input.pushedSha) {
      return "ready-to-edit";
    }
    lastHead = after.headRefOid;
    if (after.headRefOid !== input.previousHead) {
      throw new Error(
        `Release PR head moved to unexpected commit ${after.headRefOid} during publication (expected ${input.pushedSha})`,
      );
    }
    if (attempt + 1 < input.attempts) {
      await sleep(input.delayMs);
    }
  }
  throw new Error(
    `Release PR headRefOid did not advance to pushed commit ${input.pushedSha} after ${input.attempts.toString()} polls (still ${lastHead ?? "unknown"})`,
  );
}

/** The publisher owns fresh draft checks and an exact Git lease. */
export async function publishReleaseRefinement(
  input: {
    clone: string;
    body: string;
    expectedHead: string;
    env: Record<string, string>;
  },
  execute: typeof run = run,
  publishOptions: PublishReleaseRefinementOptions = {},
): Promise<"published" | "deferred"> {
  if (!/^[a-f0-9]{40}$/u.test(input.expectedHead))
    throw new Error("Expected an exact release PR head");
  const current = await readMaintenancePr(branch, input.env, execute);
  if (current === undefined)
    throw new Error("Release PR closed before publication");
  if (!current.isDraft) return "deferred";
  assertDraftUnchanged(current, input.expectedHead);
  const options = { cwd: input.clone, env: input.env, capture: true };
  const head = await execute(["git", "rev-parse", "HEAD"], options);
  const sha = head.stdout.trim();
  if (!/^[a-f0-9]{40}$/u.test(sha))
    throw new Error("Invalid local refiner head");
  await execute(
    [
      "git",
      "push",
      `--force-with-lease=refs/heads/${branch}:${input.expectedHead}`,
      "origin",
      `HEAD:refs/heads/${branch}`,
    ],
    options,
  );
  const postPushStatus = await waitForPushedPrHead(
    {
      currentNumber: current.number,
      previousHead: input.expectedHead,
      pushedSha: sha,
      env: input.env,
      attempts:
        publishOptions.postPushPollAttempts ?? DEFAULT_POST_PUSH_POLL_ATTEMPTS,
      delayMs:
        publishOptions.postPushPollDelayMs ?? DEFAULT_POST_PUSH_POLL_DELAY_MS,
    },
    execute,
    publishOptions.sleep ?? defaultSleep,
  );
  if (postPushStatus === "deferred") {
    return "deferred";
  }
  await execute(
    [
      "gh",
      "pr",
      "edit",
      current.number.toString(),
      "--repo",
      repository,
      "--body-file",
      input.body,
    ],
    options,
  );
  return "published";
}
