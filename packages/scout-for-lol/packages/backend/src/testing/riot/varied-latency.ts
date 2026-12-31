import type {
  RiotPriority,
  TrackedRiotPriority,
} from "#src/league/api/client/rate-budget-scope.ts";
import { FakeRiot, Pod, Simulation } from "./rate-simulation.ts";

const LONG_WINDOW = { seconds: 600, limit: 30_000 };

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

function heldIn(waits: number[]): number {
  return waits.filter((wait) => wait > 0).length;
}

export type MixedLoad = {
  minutes: number;
  /** `false` answers every request in order, for comparison. */
  overtaking: boolean;
  /** 0 leaves the crawl off. */
  crawlTarget: number;
  /** Whether `personal` runs beside the crawl, always wanting more. */
  personal?: boolean;
  /** Server load as a multiple of the ordinary 15% of the key. */
  serverLoad?: number;
  seed: number;
};

export type MixedLoadResult = {
  sent: Record<RiotPriority, number>;
  rejected: number;
  /** How many server requests had to wait at all, by class. */
  held: Record<TrackedRiotPriority, number>;
  /** The longest any server request waited, by class. */
  longestWaitMs: Record<TrackedRiotPriority, number>;
  /** The most the whole key used of the 600 s window. */
  peakLongWindow: number;
  /** The most `personal` used of one 600 s window, as a fraction of its limit. */
  personalPeakShare: number;
};

/**
 * Server load from two processes, with a crawl and `personal` that always want
 * more in the first.
 */
export function simulateMixedLoad(load: MixedLoad): MixedLoadResult {
  const sim = new Simulation();
  const riot = new FakeRiot();
  const random = seeded(load.seed);
  const { crawlTarget, personal = false, serverLoad = 1 } = load;
  const budgets = (attributed: boolean) => ({
    crawl: {
      target: () => crawlTarget,
      enabled: () => crawlTarget > 0,
      attributed,
    },
    personal: { enabled: () => personal, attributed },
  });
  const worker = new Pod(sim, riot, "worker", budgets(true));
  const app = new Pod(sim, riot, "app", budgets(false));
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
  const methods = ["match", "timeline", "league"];
  if (crawlTarget > 0) worker.startCrawl(8, methods);
  if (personal) worker.startSaturating("personal", 8, methods);
  worker.startBursts(
    "realtime",
    { size: 25 * serverLoad, periodMs: 5000, offsetMs: 0, endMs },
    waits.realtime,
  );
  worker.startBursts(
    "backfill",
    { size: 20 * serverLoad, periodMs: 10_000, offsetMs: 2501, endMs },
    waits.backfill,
  );
  app.startBursts(
    "interactive",
    { size: 20 * serverLoad, periodMs: 10_000, offsetMs: 4007, endMs },
    waits.interactive,
  );
  sim.runUntil(endMs);

  const all = [...worker.sends, ...app.sends];
  const sent = {
    realtime: 0,
    interactive: 0,
    backfill: 0,
    personal: 0,
    crawl: 0,
  };
  const personalByWindow = new Map<number, number>();
  for (const send of all) {
    sent[send.priority] += 1;
    if (send.priority !== "personal") continue;
    const window = Math.floor(send.at / (LONG_WINDOW.seconds * 1000));
    personalByWindow.set(window, (personalByWindow.get(window) ?? 0) + 1);
  }
  return {
    sent,
    rejected: riot.rejected.length,
    held: {
      realtime: heldIn(waits.realtime),
      interactive: heldIn(waits.interactive),
      backfill: heldIn(waits.backfill),
    },
    longestWaitMs: {
      realtime: Math.max(...waits.realtime),
      interactive: Math.max(...waits.interactive),
      backfill: Math.max(...waits.backfill),
    },
    peakLongWindow: riot.peakAppCount[1] ?? 0,
    personalPeakShare:
      Math.max(0, ...personalByWindow.values()) / LONG_WINDOW.limit,
  };
}
