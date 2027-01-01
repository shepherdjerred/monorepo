import type {
  RiotPriority,
  TrackedRiotPriority,
} from "#src/league/api/client/rate-budget.ts";
import { FakeRiot, Pod, Simulation } from "./rate-simulation.ts";

/** Answers take 100 to 500 ms, so with several in flight they overtake each other. */
const FASTEST_MS = 100;
const SLOWEST_MS = 500;
/** The same mean, for every answer: nothing overtakes. */
const STEADY_MS = 300;

/** Repeatable random numbers in (0, 1), from the Park-Miller generator. */
function seeded(seed: number): () => number {
  const modulus = 2_147_483_647;
  let state = seed;
  return () => {
    state = (state * 48_271) % modulus;
    return state / modulus;
  };
}

export type MixedLoad = {
  minutes: number;
  /** `false` answers every request in order, for comparison. */
  overtaking: boolean;
  crawlTarget: number;
  seed: number;
};

export type MixedLoadResult = {
  sent: Record<RiotPriority, number>;
  rejected: number;
  /** The longest any server request waited, by class. */
  longestWaitMs: Record<TrackedRiotPriority, number>;
  /** The most the whole key used of the 600 s window. */
  peakLongWindow: number;
};

/**
 * Ordinary server load (15% of the key) from two processes, with a crawl that
 * always wants more in the first.
 */
export function simulateMixedLoad(load: MixedLoad): MixedLoadResult {
  const sim = new Simulation();
  const riot = new FakeRiot();
  const random = seeded(load.seed);
  const crawl = { target: () => load.crawlTarget, enabled: () => true };
  const worker = new Pod(sim, riot, "worker", { ...crawl, attributed: true });
  const app = new Pod(sim, riot, "app", { ...crawl, attributed: false });
  for (const pod of [worker, app]) {
    pod.latencyMs = () =>
      load.overtaking
        ? FASTEST_MS + random() * (SLOWEST_MS - FASTEST_MS)
        : STEADY_MS;
  }

  const endMs = load.minutes * 60_000;
  const waits: Record<TrackedRiotPriority, number[]> = {
    realtime: [],
    interactive: [],
    backfill: [],
  };
  worker.startCrawl(8, ["match", "timeline", "league"]);
  worker.startBursts(
    "realtime",
    { size: 25, periodMs: 5000, offsetMs: 0, endMs },
    waits.realtime,
  );
  worker.startBursts(
    "backfill",
    { size: 20, periodMs: 10_000, offsetMs: 2501, endMs },
    waits.backfill,
  );
  app.startBursts(
    "interactive",
    { size: 20, periodMs: 10_000, offsetMs: 4007, endMs },
    waits.interactive,
  );
  sim.runUntil(endMs);

  const all = [...worker.sends, ...app.sends];
  const sent = { realtime: 0, interactive: 0, backfill: 0, crawl: 0 };
  for (const send of all) sent[send.priority] += 1;
  return {
    sent,
    rejected: riot.rejected.length,
    longestWaitMs: {
      realtime: Math.max(...waits.realtime),
      interactive: Math.max(...waits.interactive),
      backfill: Math.max(...waits.backfill),
    },
    peakLongWindow: riot.peakAppCount[1] ?? 0,
  };
}
