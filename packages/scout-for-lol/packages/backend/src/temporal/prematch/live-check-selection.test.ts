import { describe, expect, test } from "vitest";
import { DiscordGuildIdSchema, LeaguePuuidSchema } from "@scout-for-lol/data";
import { LIVE_GAME_CHECKS_PER_SCAN } from "@scout-for-lol/data/polling-config.ts";
import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import { selectMatchPollAccounts } from "#src/league/tasks/postmatch/match-discovery-selection.ts";
import { selectLiveCheckAccounts } from "#src/temporal/prematch/live-check-selection.ts";
import { calculatePollingInterval } from "#src/utils/polling-intervals.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-01T00:00:00.000Z");
const RUN_MINUTES = 6 * 60;
const SETTLE_MINUTES = 30;
/** How long one finished-games read takes, measured in production. */
const FINISHED_READ_MS = 180;
const GUILD = DiscordGuildIdSchema.parse("123456789012345678");

/** Production's mix on 2026-12-31: accounts by time since their last game. */
const ROSTER = [
  { count: 35, sinceLastGame: 1.5 * HOUR },
  { count: 36, sinceLastGame: 7 * HOUR },
  { count: 59, sinceLastGame: 18 * HOUR },
  { count: 119, sinceLastGame: 96 * HOUR },
  { count: 85, sinceLastGame: 400 * HOUR },
  { count: 60, sinceLastGame: 1000 * HOUR },
  { count: 75, sinceLastGame: undefined },
];

type SimulatedAccount = {
  puuid: PollableRiotAccount["puuid"];
  sinceLastGame: number | undefined;
  finishedCheckedAt: number;
  liveCheckedAt: number;
  longestGap: number;
};

/** Repeatable pseudo-random numbers in [0, 1). */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

function simulatedAccounts(random: () => number): SimulatedAccount[] {
  return ROSTER.flatMap(({ count, sinceLastGame }) =>
    Array.from({ length: count }, () => {
      const id = Math.floor(random() * 1e9).toString();
      return {
        puuid: LeaguePuuidSchema.parse(id.padEnd(78, "x")),
        sinceLastGame,
        finishedCheckedAt: START - random() * 15 * MINUTE,
        liveCheckedAt: START - random() * 15 * MINUTE,
        longestGap: 0,
      };
    }),
  );
}

/**
 * Six hours of both schedules over the production mix, on the real selection
 * functions: the finished-games pass every minute, the live scan every 30
 * seconds, each starting 1 to 4 seconds after its tick. `liveTime: "shared"` is
 * how the live scan worked while it read the finished-games time.
 */
function simulate(input: {
  finishedLimit: number;
  liveTime: "shared" | "own";
}): SimulatedAccount[] {
  const random = sequence(7);
  const accounts = simulatedAccounts(random);
  let writes: { at: number; account: SimulatedAccount; value: number }[] = [];

  const applyWrites = (now: number): void => {
    for (const write of writes) {
      if (write.at <= now) write.account.finishedCheckedAt = write.value;
    }
    writes = writes.filter((write) => write.at > now);
  };
  const view = (now: number): PollableRiotAccount[] =>
    accounts.map((account) => ({
      puuid: account.puuid,
      region: "EU_WEST",
      serverIds: [GUILD],
      lastMatchTime:
        account.sinceLastGame === undefined
          ? undefined
          : new Date(now - account.sinceLastGame),
      lastCheckedAt: new Date(account.finishedCheckedAt),
      lastLiveCheckedAt: new Date(
        input.liveTime === "own"
          ? account.liveCheckedAt
          : account.finishedCheckedAt,
      ),
    }));
  const byPuuid = new Map(accounts.map((account) => [account.puuid, account]));
  const observeGap = (account: SimulatedAccount, now: number): void => {
    if (now < START + SETTLE_MINUTES * MINUTE) return;
    account.longestGap = Math.max(
      account.longestGap,
      now - account.liveCheckedAt,
    );
  };
  const liveScan = (now: number): void => {
    applyWrites(now);
    const { selected } = selectLiveCheckAccounts({
      accounts: view(now),
      currentTime: new Date(now),
      limit: LIVE_GAME_CHECKS_PER_SCAN,
    });
    for (const { puuid } of selected) {
      const account = byPuuid.get(puuid);
      if (account === undefined) throw new Error("unknown simulated account");
      observeGap(account, now);
      account.liveCheckedAt = now;
    }
  };
  const finishedPass = (now: number): void => {
    applyWrites(now);
    const selected = selectMatchPollAccounts({
      accounts: view(now),
      requiredPuuids: new Set(),
      currentTime: new Date(now),
      ordinaryLimit: input.finishedLimit,
    });
    for (const [index, { puuid }] of selected.entries()) {
      const account = byPuuid.get(puuid);
      if (account === undefined) throw new Error("unknown simulated account");
      writes.push({ at: now + index * FINISHED_READ_MS, account, value: now });
    }
  };

  const startDelay = (): number => (1 + random() * 3) * SECOND;
  for (let minute = 0; minute < RUN_MINUTES; minute += 1) {
    const tick = START + minute * MINUTE;
    const runs = [
      { at: tick + startDelay(), run: liveScan },
      { at: tick + startDelay(), run: finishedPass },
      { at: tick + 30 * SECOND + startDelay(), run: liveScan },
    ].toSorted((left, right) => left.at - right.at);
    for (const { at, run } of runs) run(at);
  }
  const end = START + RUN_MINUTES * MINUTE;
  for (const account of accounts) observeGap(account, end);
  return accounts;
}

function minutesPastInterval(account: SimulatedAccount): number {
  const now = new Date(START);
  const interval = calculatePollingInterval(
    account.sinceLastGame === undefined
      ? undefined
      : new Date(START - account.sinceLastGame),
    now,
  );
  return account.longestGap / MINUTE - interval;
}

function pollable(
  label: string,
  times: Partial<
    Pick<
      PollableRiotAccount,
      "lastMatchTime" | "lastCheckedAt" | "lastLiveCheckedAt"
    >
  >,
): PollableRiotAccount {
  return {
    puuid: LeaguePuuidSchema.parse(label.padEnd(78, "x")),
    region: "EU_WEST",
    serverIds: [GUILD],
    lastMatchTime: undefined,
    lastCheckedAt: undefined,
    lastLiveCheckedAt: undefined,
    ...times,
  };
}

describe("live-check coverage under a faster finished-games pass", () => {
  test("a shared time leaves accounts unchecked for longer than a game lasts", () => {
    const accounts = simulate({ finishedLimit: 150, liveTime: "shared" });
    const missed = accounts.filter(
      ({ longestGap }) => longestGap > 60 * MINUTE,
    );
    expect(missed.length).toBeGreaterThan(50);
  });

  test.each([50, 100, 150])(
    "its own time keeps every account within 4 minutes of its interval at %i finished checks",
    (finishedLimit) => {
      const accounts = simulate({ finishedLimit, liveTime: "own" });
      expect(
        Math.max(...accounts.map((entry) => minutesPastInterval(entry))),
      ).toBeLessThan(4);
    },
  );
});

describe("selectLiveCheckAccounts", () => {
  const now = new Date(START);
  const minutesAgo = (minutes: number): Date =>
    new Date(START - minutes * MINUTE);

  test("ignores the finished-games time", () => {
    const quiet = pollable("quiet", {
      lastCheckedAt: now,
      lastLiveCheckedAt: minutesAgo(16),
    });
    const recent = pollable("recent", {
      lastCheckedAt: undefined,
      lastLiveCheckedAt: minutesAgo(5),
    });
    expect(
      selectLiveCheckAccounts({
        accounts: [recent, quiet],
        currentTime: now,
        limit: 50,
      }),
    ).toEqual({ due: 1, selected: [quiet] });
  });

  test("takes never-checked accounts first, then the longest unchecked", () => {
    const older = pollable("older", { lastLiveCheckedAt: minutesAgo(40) });
    const newer = pollable("newer", { lastLiveCheckedAt: minutesAgo(20) });
    const never = pollable("never", {});
    expect(
      selectLiveCheckAccounts({
        accounts: [newer, older, never],
        currentTime: now,
        limit: 2,
      }),
    ).toEqual({ due: 3, selected: [never, older] });
  });
});
