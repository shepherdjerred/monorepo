import { describe, expect, test } from "vitest";
import {
  DEFAULT_RIOT_BUDGET_CONFIG,
  RiotBudgetLedger,
  type RiotBudgetLedgerOptions,
} from "./rate-budget.ts";
import type { RiotPriority } from "./rate-budget-scope.ts";

/**
 * The yielding classes' rules on one 1000-request window, so a count reads as
 * a per-mille share of it. Below the total caps, servers
 * must never wait for personal or the crawl.
 */

const ROUTE = "europe";
const METHOD = "match";
const WINDOW_MS = 10_000;
const TRACKED = ["realtime", "interactive", "backfill"] as const;
const YIELDING = ["personal", "crawl"] as const;

function setup(options: Partial<RiotBudgetLedgerOptions> = {}) {
  let now = 0;
  let count = 0;
  const ledger = new RiotBudgetLedger({
    clock: () => now,
    crawl: { target: () => 0.85, enabled: () => true, attributed: true },
    personal: { enabled: () => true, attributed: true },
    ...options,
  });
  const headers = (extra: Record<string, string> = {}): Headers =>
    new Headers({
      "x-app-rate-limit": "1000:10",
      "x-app-rate-limit-count": `${count.toString()}:10`,
      ...extra,
    });
  const admit = (priority: RiotPriority) =>
    ledger.admit({ route: ROUTE, method: METHOD, priority });
  const answer = (priority: RiotPriority): void => {
    count += 1;
    ledger.observe(ROUTE, METHOD, headers(), { priority, sentAt: now });
  };
  const limited = (priority: RiotPriority): void => {
    const refusal = headers({ "retry-after": "3" });
    ledger.observe(ROUTE, METHOD, refusal, { priority, sentAt: now });
    ledger.recordRateLimited(ROUTE, METHOD, refusal, priority);
  };
  return {
    ledger,
    admit,
    answer,
    limited,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    /** The whole key's usage, as other processes left it. */
    setCount: (value: number) => {
      count = value;
    },
    count: () => count,
    /** Sends until refused; returns how many went. */
    saturate: (priority: RiotPriority): number => {
      let sent = 0;
      while (admit(priority).ok) {
        answer(priority);
        sent += 1;
      }
      return sent;
    },
  };
}

const PAIRS = YIELDING.flatMap((yielding) =>
  TRACKED.map((tracked) => [yielding, tracked] as const),
);

describe.each(PAIRS)("%s never holds %s", (yielding, tracked) => {
  test("with a call in flight and no fresh count", () => {
    const { admit } = setup();
    expect(admit(yielding).ok).toBe(true);
    expect(admit(tracked)).toEqual({ ok: true });
  });

  test("after Riot told it 'too many requests', then while it probes again", () => {
    const { admit, answer, limited, advance } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    advance(WINDOW_MS / 2);
    expect(admit(yielding).ok).toBe(true);
    limited(yielding);
    expect(admit(yielding)).toEqual({
      ok: false,
      waitMs: 3000,
      reason: "retry-after",
    });
    expect(admit(tracked)).toEqual({ ok: true });
    answer(tracked);
    advance(3000);
    expect(admit(yielding).ok).toBe(true);
    expect(admit(tracked)).toEqual({ ok: true });
  });

  test("with its share full", () => {
    const { admit, answer, saturate, advance } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    advance(WINDOW_MS - 1);
    expect(saturate(yielding)).toBeGreaterThan(0);
    expect(admit(tracked)).toEqual({ ok: true });
  });
});

describe("personal's share", () => {
  test("stops at 15% of the window, counting its calls in flight", () => {
    const { admit, answer, saturate } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    for (let index = 0; index < 10; index += 1) {
      expect(admit("personal").ok).toBe(true);
    }
    expect(saturate("personal")).toBe(140);
    expect(admit("personal")).toMatchObject({
      ok: false,
      reason: "app-window",
    });
  });

  test("stops when everything together reaches 85%, its share unused", () => {
    const { admit, answer, saturate, setCount, count } = setup();
    expect(admit("realtime").ok).toBe(true);
    setCount(839);
    answer("realtime");
    expect(saturate("personal")).toBe(10);
    expect(count()).toBe(850);
  });

  test("leaves the crawl what remains, and both together stop at 85%", () => {
    const { admit, answer, saturate, advance, count } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    advance(WINDOW_MS - 1);
    expect(saturate("personal")).toBe(150);
    expect(saturate("crawl")).toBe(699);
    expect(count()).toBe(850);
    // Backfill keeps its room up to 90%, realtime up to 95%.
    expect(saturate("backfill")).toBe(50);
    expect(saturate("realtime")).toBe(50);
  });

  test("starts again with the next window", () => {
    const { admit, answer, saturate, advance, setCount } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    expect(saturate("personal")).toBe(150);
    advance(WINDOW_MS);
    setCount(0);
    expect(saturate("personal")).toBe(150);
  });

  test("probes only when nothing else is in flight", () => {
    const { admit } = setup();
    expect(admit("crawl").ok).toBe(true);
    expect(admit("personal")).toMatchObject({ reason: "probe-in-flight" });
  });
});

describe("cooldowns", () => {
  test.each([
    ["personal", "crawl"],
    ["crawl", "personal"],
  ] as const)("one on %s does not hold %s", (cooled, other) => {
    const { admit, answer, limited, advance } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    advance(WINDOW_MS / 2);
    expect(admit(cooled).ok).toBe(true);
    limited(cooled);
    expect(admit(other)).toEqual({ ok: true });
  });

  test("one on a server's call holds personal too", () => {
    const { admit, limited } = setup();
    expect(admit("realtime").ok).toBe(true);
    limited("realtime");
    expect(admit("personal")).toMatchObject({ reason: "retry-after" });
  });
});

/** How many backfill calls still fit beside `used` calls from elsewhere. */
function backfillRoom(
  used: number,
  options: Partial<RiotBudgetLedgerOptions>,
): number {
  const { ledger, answer, saturate, setCount } = setup(options);
  ledger.reserve(ROUTE, METHOD, "realtime");
  setCount(used - 1);
  answer("realtime");
  return saturate("backfill");
}
const crawl = (target: number, enabled = true) => ({
  target: () => target,
  enabled: () => enabled,
  attributed: false,
});

const elsewhere = (enabled: boolean) => ({
  crawl: crawl(0.85, false),
  personal: { enabled: () => enabled, attributed: false },
});

describe("a server's own share", () => {
  test("leaves out personal's calls where they are counted", () => {
    const { admit, answer, saturate } = setup();
    expect(admit("realtime").ok).toBe(true);
    answer("realtime");
    expect(saturate("personal")).toBe(150);
    // 0.6 of the window is backfill's; personal's 150 is not part of it.
    expect(saturate("backfill")).toBe(599);
  });

  test("assumes personal's whole 15% where they are not, only while it is on", () => {
    expect(backfillRoom(500, elsewhere(true))).toBe(250);
    expect(backfillRoom(500, elsewhere(false))).toBe(100);
  });

  test("never assumes personal and the crawl took more than 85% together", () => {
    const personal = { enabled: () => true, attributed: false };
    // 0.5 + 0.15 of the window; then 0.85, not 1.0.
    expect(backfillRoom(700, { crawl: crawl(0.5), personal })).toBe(200);
    const { ledger, answer, saturate, setCount } = setup({
      crawl: crawl(0.85),
      personal,
      config: {
        ...DEFAULT_RIOT_BUDGET_CONFIG,
        ceilings: { ...DEFAULT_RIOT_BUDGET_CONFIG.ceilings, backfill: 0.01 },
      },
    });
    ledger.reserve(ROUTE, METHOD, "realtime");
    setCount(854);
    answer("realtime");
    expect(saturate("backfill")).toBe(5);
  });
});

test.each([
  ["personal's total cap at a server's", { personalTotalCap: 0.9 }],
  [
    "personal's share above its total cap",
    { ceilings: { ...DEFAULT_RIOT_BUDGET_CONFIG.ceilings, personal: 0.86 } },
  ],
])("a ledger refuses to start with %s", (_name, override) => {
  expect(
    () =>
      new RiotBudgetLedger({
        clock: () => 0,
        config: { ...DEFAULT_RIOT_BUDGET_CONFIG, ...override },
      }),
  ).toThrow(/personal total cap and crawl max/u);
});
