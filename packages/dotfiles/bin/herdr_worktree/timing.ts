import { fields } from "../herdr_worker_cli.ts";

// Per-request durations only. Never include command arguments, prompts or credentials.
export type StageMs = Partial<
  Record<
    | "credentials"
    | "naming"
    | "allocation"
    | "fetch"
    | "claim"
    | "checkout"
    | "space"
    | "promptReady"
    | "firstMessage",
    number
  >
>;

export async function measureStage<T>(
  stages: StageMs,
  stage: keyof StageMs,
  run: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  try {
    return await run();
  } finally {
    stages[stage] = Math.round(performance.now() - start);
  }
}

export function parseAllocation(stdout: string): {
  branch: string;
  path: string;
  dedupe: "started" | "skipped";
  timings: StageMs;
} {
  const allocation = fields(JSON.parse(stdout), "Worktree allocation");
  const branch = allocation.get("branch");
  const checkoutPath = allocation.get("path");
  if (typeof branch !== "string" || typeof checkoutPath !== "string")
    throw new TypeError("Worktree allocator returned no branch or path.");
  const dedupe = allocation.get("dedupe");
  if (dedupe !== undefined && dedupe !== "started" && dedupe !== "skipped")
    throw new TypeError(
      "Worktree allocator returned an invalid dedupe status.",
    );
  // Only accept the allocator's numeric measurements from a remote peer.
  const stageMs: StageMs = {};
  const timings = allocation.get("stageMs");
  if (timings !== undefined) {
    const durations = fields(timings, "Allocator timings");
    for (const stage of ["fetch", "claim", "checkout"] as const) {
      const ms = durations.get(stage);
      if (ms === undefined) continue;
      if (typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < 0)
        throw new TypeError("Invalid allocator stage duration.");
      stageMs[stage] = ms;
    }
  }
  // A peer running an older worker omits this field.
  return {
    branch,
    path: checkoutPath,
    dedupe: dedupe ?? "skipped",
    timings: stageMs,
  };
}
