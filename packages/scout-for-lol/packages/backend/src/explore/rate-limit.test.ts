import { beforeEach, describe, expect, test } from "vitest";
import type { ScoutUserId, ExploreQuotaSnapshot } from "@scout-for-lol/data";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";
import {
  getExploreQuotaStatus,
  resetExploreRateLimitStateForTests,
  tryStartExploreTurn,
  waitForExploreConversation,
} from "#src/explore/rate-limit.ts";

const userDiscordId = testAccountId("1");
const userId = testScoutUserId(userDiscordId);
const otherUserDiscordId = testAccountId("2");
const otherUserId = testScoutUserId(otherUserDiscordId);
const now = Date.UTC(2026, 4, 17, 12, 0, 0);
const MINUTE_MS = 60 * 1000;

beforeEach(() => {
  resetExploreRateLimitStateForTests();
});

/** Reserve, charge, and release — what a turn that actually ran does. */
function completeTurn(id: ScoutUserId, at: number): void {
  const ticket = tryStartExploreTurn({ userId: id, pool: "server" }, at);
  if (!ticket.allowed) {
    throw new Error(`expected an allowed turn: ${ticket.reason}`);
  }
  ticket.commit();
  ticket.finish();
}

function minuteSnapshot(id: ScoutUserId, at: number): ExploreQuotaSnapshot {
  const snapshot = getExploreQuotaStatus(
    { userId: id, pool: "server" },
    at,
  ).quota.find((entry) => entry.scope === "user" && entry.window === "minute");
  if (snapshot === undefined) {
    throw new Error("expected a per-minute user quota snapshot");
  }
  return snapshot;
}

/** Remaining questions in the per-minute user bucket. */
function minuteRemaining(id: ScoutUserId, at: number): number {
  return minuteSnapshot(id, at).remaining;
}

/**
 * Read from the engine rather than restated here: these tests are about the
 * reserve/commit/release contract, and hard-coding the allowance made every
 * one of them fail the next time the limit was tuned.
 */
const MINUTE_LIMIT = minuteSnapshot(userId, now).limit;

/** Spend the whole per-minute allowance, leaving the bucket empty. */
function exhaustMinute(id: ScoutUserId, at: number): void {
  for (let index = 0; index < MINUTE_LIMIT; index++) {
    completeTurn(id, at);
  }
}

describe("explore rate limit", () => {
  test("one user has one active turn across every conversation", () => {
    const first = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (!first.allowed) {
      throw new Error("expected the first turn to be allowed");
    }

    const second = tryStartExploreTurn({ userId, pool: "server" }, now);
    expect(second.allowed).toBe(false);
    expect(
      getExploreQuotaStatus({ userId, pool: "server" }, now).activeRun,
    ).toBe(true);

    first.finish();
    expect(
      getExploreQuotaStatus({ userId, pool: "server" }, now).activeRun,
    ).toBe(false);
    const next = tryStartExploreTurn({ userId, pool: "server" }, now);
    expect(next.allowed).toBe(true);
    if (next.allowed) next.finish();
  });

  test("conversation claims serialize turns across adapters", async () => {
    const first = tryStartExploreTurn({ userId, pool: "server" }, now);
    const second = tryStartExploreTurn(
      { userId: otherUserId, pool: "server" },
      now,
    );
    if (!first.allowed || !second.allowed) {
      throw new Error("expected both turn slots to be allowed");
    }

    expect(first.claimConversation("conversation-a")).toBe(true);
    expect(second.claimConversation("conversation-a")).toBe(false);
    const released = waitForExploreConversation("conversation-a");
    first.finish();
    await released;
    expect(second.claimConversation("conversation-a")).toBe(true);
    second.finish();
  });

  test("the sixth concurrent turn is rejected by the global cap", () => {
    const tickets = Array.from({ length: 5 }, (_, index) =>
      tryStartExploreTurn(
        {
          userId: testScoutUserId(testAccountId((index + 10).toString())),
          pool: "server",
        },
        now,
      ),
    );
    expect(tickets.every((ticket) => ticket.allowed)).toBe(true);

    const rejected = tryStartExploreTurn(
      { userId: otherUserId, pool: "server" },
      now,
    );
    expect(rejected.allowed).toBe(false);
    if (rejected.allowed) {
      throw new Error("expected the global-cap rejection");
    }
    expect(rejected.reason).toMatch(/busy/i);

    for (const ticket of tickets) {
      if (ticket.allowed) ticket.finish();
    }
  });

  test("the per-minute allowance is enforced and then resets", () => {
    exhaustMinute(userId, now);

    const limited = tryStartExploreTurn({ userId, pool: "server" }, now);
    expect(limited.allowed).toBe(false);
    if (limited.allowed) {
      throw new Error("expected a rejection");
    }
    expect(limited.reason).toContain(
      `${MINUTE_LIMIT.toString()} of ${MINUTE_LIMIT.toString()} questions`,
    );
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);

    // A fixed window starts at its first request, so it clears a minute later.
    const afterWindow = now + MINUTE_MS + 1;
    const allowed = tryStartExploreTurn(
      { userId, pool: "server" },
      afterWindow,
    );
    expect(allowed.allowed).toBe(true);
  });

  test("quotas are charged per user, not shared between people", () => {
    exhaustMinute(userId, now);
    expect(tryStartExploreTurn({ userId, pool: "server" }, now).allowed).toBe(
      false,
    );

    const other = tryStartExploreTurn(
      { userId: otherUserId, pool: "server" },
      now,
    );
    expect(other.allowed).toBe(true);
  });

  test("finish is idempotent so a double release cannot free a slot twice", () => {
    const ticket = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (!ticket.allowed) {
      throw new Error("expected an allowed turn");
    }
    ticket.finish();
    ticket.finish();

    // Still only one slot was ever taken: a fresh turn is allowed, and the
    // user has no run in flight.
    expect(
      getExploreQuotaStatus({ userId, pool: "server" }, now).activeRun,
    ).toBe(false);
    expect(tryStartExploreTurn({ userId, pool: "server" }, now).allowed).toBe(
      true,
    );
  });

  /**
   * The reserve/commit split exists for this: a request is charged only once
   * it is known to be a real turn. Otherwise anyone allowlisted could drain
   * the shared global allowance with requests naming conversations that do not
   * exist, and lock everyone else out.
   */
  test("a reserved turn that never commits costs no quota", () => {
    const before = minuteRemaining(userId, now);

    const ticket = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (!ticket.allowed) {
      throw new Error("expected an allowed turn");
    }
    // The route's 400/404 path: release the slot, having charged nothing.
    ticket.finish();

    expect(minuteRemaining(userId, now)).toBe(before);
    expect(
      getExploreQuotaStatus({ userId, pool: "server" }, now).activeRun,
    ).toBe(false);
  });

  test("concurrent reservations cannot over-admit the final quota slot", () => {
    for (let index = 0; index < MINUTE_LIMIT - 1; index++) {
      completeTurn(userId, now);
    }

    const finalSlot = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (!finalSlot.allowed) {
      throw new Error("expected the final quota slot to be reserved");
    }
    const overLimit = tryStartExploreTurn({ userId, pool: "server" }, now);
    expect(overLimit.allowed).toBe(false);
    expect(minuteRemaining(userId, now)).toBe(0);

    finalSlot.finish();
    expect(minuteRemaining(userId, now)).toBe(1);
    const retry = tryStartExploreTurn({ userId, pool: "server" }, now);
    expect(retry.allowed).toBe(true);
    if (retry.allowed) retry.finish();
  });

  test("a committed turn does spend its quota", () => {
    // The other half of the contract — without this, forgetting to commit
    // would read as "unlimited free turns" rather than as a bug.
    const before = minuteRemaining(userId, now);

    const ticket = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (!ticket.allowed) {
      throw new Error("expected an allowed turn");
    }
    ticket.commit();
    ticket.finish();

    expect(minuteRemaining(userId, now)).toBe(before - 1);
  });

  test("commit is idempotent so a turn cannot be charged twice", () => {
    const before = minuteRemaining(userId, now);

    const ticket = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (!ticket.allowed) {
      throw new Error("expected an allowed turn");
    }
    ticket.commit();
    ticket.commit();
    ticket.finish();

    expect(minuteRemaining(userId, now)).toBe(before - 1);
  });

  test("a rejected turn reports the quota it hit", () => {
    exhaustMinute(userId, now);
    const limited = tryStartExploreTurn({ userId, pool: "server" }, now);
    if (limited.allowed) {
      throw new Error("expected a rejection");
    }
    const minute = limited.quota.find(
      (snapshot) => snapshot.scope === "user" && snapshot.window === "minute",
    );
    expect(minute?.remaining).toBe(0);
    expect(minute?.used).toBe(MINUTE_LIMIT);
  });
});
