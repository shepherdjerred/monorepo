import { describe, expect, test } from "vitest";
import { simulateMixedLoad } from "#src/testing/riot/varied-latency.ts";
import { RiotBudgetLedger } from "./rate-budget.ts";
import { RateLimiter } from "./rate-limiter.ts";

/**
 * Riot's answers overtake each other when several requests are in flight. The
 * ledger must not take an older, lower count for the start of a new window.
 */

const URL = "https://europe.api.riotgames.com/lol/match/v5/matches/EUW1_1";

function setup() {
  let now = 0;
  const ledger = new RiotBudgetLedger({ clock: () => now });
  const limiter = new RateLimiter(
    { ledger, concurrency: 8, maxRetries: 0 },
    { now: () => now, random: () => 0, sleep: () => Promise.resolve() },
  );
  return {
    /** Sends a crawl call; the returned function answers it with this count. */
    send: async () => {
      const answer = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<undefined>();
      const done = limiter.execute(
        URL,
        () => {
          started.resolve(undefined);
          return answer.promise;
        },
        { priority: "crawl" },
      );
      await started.promise;
      return async (count: number): Promise<void> => {
        answer.resolve(
          Response.json(
            {},
            {
              headers: {
                "x-app-rate-limit": "1000:10",
                "x-app-rate-limit-count": `${count.toString()}:10`,
              },
            },
          ),
        );
        await done;
      };
    },
    at: (milliseconds: number) => {
      now = milliseconds;
    },
    window: () => ledger.windowUsage("europe")[0],
  };
}

describe("answers that overtake each other", () => {
  test("a late, lower count neither lowers the total nor forgets a class's share", async () => {
    const { send, at, window } = setup();
    await (
      await send()
    )(149);
    at(100);
    const first = await send();
    const second = await send();
    at(300);
    await second(151);
    at(400);
    await first(150);
    expect(window()).toMatchObject({
      count: 151,
      yieldingCounts: { crawl: 3 },
    });
  });

  test("a new window's first answer opens it, even one sent before the last count", async () => {
    const { send, at, window } = setup();
    await (
      await send()
    )(400);
    at(9000);
    const slow = await send();
    at(9100);
    await (
      await send()
    )(401);
    at(9400);
    await slow(1);
    expect(window()).toMatchObject({ count: 1, yieldingCounts: { crawl: 1 } });
  });

  test("a request sent after the last count opens a new window at any lower count", async () => {
    const { send, at, window } = setup();
    await (
      await send()
    )(100);
    at(9000);
    const answer = await send();
    at(9200);
    await answer(99);
    expect(window()).toMatchObject({ count: 99, yieldingCounts: { crawl: 1 } });
  });

  test("the old window's last answer does not fill the new window", async () => {
    const { send, at, window } = setup();
    await (
      await send()
    )(400);
    at(9000);
    const straggler = await send();
    at(9100);
    await (
      await send()
    )(3);
    at(9300);
    await straggler(401);
    expect(window()).toMatchObject({ count: 3, yieldingCounts: { crawl: 1 } });
  });
});

describe("a day's traffic with answers out of order", () => {
  test.each([0.25, 0.85])(
    "with a crawl target of %s, the crawl gets its share and servers don't wait for it",
    (crawlTarget) => {
      for (const seed of [1, 2]) {
        const load = { minutes: 20, crawlTarget, seed };
        const inOrder = simulateMixedLoad({ ...load, overtaking: false });
        const { sent, ...result } = simulateMixedLoad({
          ...load,
          overtaking: true,
        });
        expect(sent.crawl).toBeGreaterThan(inOrder.sent.crawl * 0.9);
        expect(sent.crawl).toBeLessThan(inOrder.sent.crawl * 1.15);
        expect(result.peakLongWindow).toBeLessThan(30_000 * crawlTarget * 1.05);
        expect(result.rejected).toBe(0);
        for (const priority of [
          "realtime",
          "interactive",
          "backfill",
        ] as const) {
          expect(sent[priority]).toBe(inOrder.sent[priority]);
        }
        expect(result.longestWaitMs.realtime).toBeLessThan(1000);
        expect(result.longestWaitMs.interactive).toBeLessThan(1000);
      }
    },
  );
});

describe("personal always wanting more, with answers out of order", () => {
  // At one and two times the ordinary server load. Personal's 15% is room the
  // servers no longer have, so near a full window they do wait for it.
  test.each([
    { serverLoad: 1, crawlTarget: 0.25 },
    { serverLoad: 1, crawlTarget: 0.85 },
    { serverLoad: 2, crawlTarget: 0 },
    { serverLoad: 2, crawlTarget: 0.85 },
  ])("stays at 15% and holds servers no more: %o", (scenario) => {
    for (const seed of [1, 2]) {
      const load = { minutes: 20, overtaking: true, seed, ...scenario };
      const without = simulateMixedLoad(load);
      const beside = simulateMixedLoad({ ...load, personal: true });
      expect(beside.personalPeakShare).toBeGreaterThan(0.14);
      expect(beside.personalPeakShare).toBeLessThan(0.16);
      expect(beside.rejected).toBe(0);
      for (const priority of ["realtime", "interactive", "backfill"] as const) {
        const calls = without.sent[priority];
        expect(beside.sent[priority]).toBe(calls);
        // Fewer than 1 in 100 more; most waits are for a server's own probe.
        expect(beside.held[priority]).toBeLessThan(
          without.held[priority] + calls / 100,
        );
        expect(beside.longestWaitMs[priority]).toBeLessThan(1000);
      }
    }
  });
});
