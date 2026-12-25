import { expireUncertainAttempts } from "./attempt-expiry.ts";
import { describe, expect, it, vi } from "vitest";
import {
  assertPromotionUrl,
  initialPromotionState,
  policyEligibleAt,
  promotionDispatchAt,
  PromotionManifestSchema,
  promotionRunBlocked,
  promotionModerationHold,
} from "./model.ts";
import {
  PromotionControlSchema,
  resumePausedRedditPromotionAt,
} from "./control.ts";
import type { PromotionTarget } from "./model.ts";

describe("promotion history and target boundaries", () => {
  it("requires a fixed Discord assignment matching the actual thread URL", () => {
    const target = {
      id: "discord-fixture",
      name: "Fixture",
      account: "discord",
      url: "https://discord.com/channels/111/222/threads/333",
      rulesUrl: "https://discord.com/channels/111/222/threads/333",
      hosts: ["discord.com"],
      action: "repost",
      content: "directory",
      discordInviteSurface: "discord-fixture",
      minimumIntervalSeconds: 0,
      notes: "Caller assigned channel",
    };
    const manifest = {
      version: 1,
      serverIdentity: "the-storm",
      targets: [target],
    };
    expect(PromotionManifestSchema.safeParse(manifest).success).toBe(false);
    const discord = { guildId: "111", channelId: "333", username: "outreach" };
    expect(
      PromotionManifestSchema.safeParse({
        ...manifest,
        targets: [{ ...target, discord }],
      }).success,
    ).toBe(true);
    const { discordInviteSurface: _omitted, ...targetWithoutSurface } = target;
    expect(
      PromotionManifestSchema.safeParse({
        ...manifest,
        targets: [{ ...targetWithoutSurface, discord }],
      }).success,
    ).toBe(false);
    expect(
      PromotionManifestSchema.safeParse({
        ...manifest,
        targets: [{ ...target, discord: { ...discord, channelId: "222" } }],
      }).success,
    ).toBe(false);
  });
  it("calculates a rolling boundary from the Nth newest action", () => {
    const now = Date.parse("2026-10-26T12:00:00.000Z");
    const policy = {
      kind: "rolling" as const,
      maxActions: 2,
      windowSeconds: 3600,
    };
    expect(
      policyEligibleAt(policy, [now - 1000, now - 2000, now - 4000], now),
    ).toBe(now - 2000 + 3_600_000);
    expect(() => policyEligibleAt(policy, [now + 1], now)).toThrow("future");
  });
  it("retains real calendar boundaries across daylight saving", () => {
    const now = Date.parse("2026-11-01T08:30:00.000Z");
    expect(
      policyEligibleAt(
        {
          kind: "calendar-day",
          maxActions: 1,
          timezone: "America/Los_Angeles",
        },
        [now],
        now,
      ),
    ).toBe(Date.parse("2026-11-02T08:00:00.000Z"));
  });
  it("limits Reddit to old.reddit.com and the target community/history", () => {
    const reddit: PromotionTarget = {
      id: "reddit-mcservers",
      name: "Minecraft Servers",
      account: "reddit",
      url: "https://old.reddit.com/r/mcservers/",
      rulesUrl: "https://old.reddit.com/r/mcservers/",
      hosts: ["old.reddit.com"],
      action: "repost",
      content: "reddit-mcservers",
      minimumIntervalSeconds: 604_800,
      notes: "Fixture community",
    };
    expect(() =>
      assertPromotionUrl(reddit, "https://www.reddit.com/r/mcservers/"),
    ).toThrow("scope");
    expect(() =>
      assertPromotionUrl(reddit, "https://old.reddit.com/r/other/submit"),
    ).toThrow("community");
    expect(
      assertPromotionUrl(
        reddit,
        "https://old.reddit.com/user/the_storm_mc/submitted/",
      ).hostname,
    ).toBe("old.reddit.com");
    expect(() =>
      assertPromotionUrl(
        reddit,
        "https://user:password@old.reddit.com/r/mcservers/",
      ),
    ).toThrow("scope");
  });
});

describe("resuming a standalone Reddit target after a manual publication", () => {
  const target: PromotionTarget = {
    id: "reddit-minecraftserver",
    name: "r/MinecraftServer",
    account: "reddit",
    url: "https://old.reddit.com/r/MinecraftServer/",
    rulesUrl: "https://old.reddit.com/r/MinecraftServer/about/rules/",
    hosts: ["old.reddit.com"],
    action: "repost",
    content: "reddit-minecraftserver",
    minimumIntervalSeconds: 86_400,
    notes: "Fixture community",
  };
  const now = Date.parse("2026-12-12T23:00:00Z");
  const notBefore = "2026-12-13T23:30:00Z";
  const previousFilter = {
    occurrenceId: "previous-filter",
    attemptedAt: "2026-11-08T20:00:00Z",
    settledAt: "2026-11-08T20:01:00Z",
    status: "filtered" as const,
    receiptUrl: null,
    evidenceKey: null,
    contentHash: "fixture",
    beforeSubmission: [],
  };
  const paused = {
    ...initialPromotionState(target.id, 1800),
    paused: true,
    attempts: [previousFilter],
  };

  it("pins dispatch and applies the exact target's review of an older filter", () => {
    const resumed = resumePausedRedditPromotionAt(
      target,
      paused,
      notBefore,
      now,
    );
    expect(resumed).toEqual({
      ...paused,
      paused: false,
      nextEligibleAt: notBefore,
      reviewedFilterOccurrenceId: previousFilter.occurrenceId,
    });
    expect(promotionRunBlocked(resumed)).toBe(false);
    expect(promotionDispatchAt(target, resumed)).toBe(Date.parse(notBefore));
    expect(resumePausedRedditPromotionAt(target, resumed, notBefore, now)).toBe(
      resumed,
    );
  });

  it("rests a filtered community for a week, even when a later action expires unconfirmed", () => {
    const state = {
      ...paused,
      attempts: [
        ...paused.attempts,
        {
          ...previousFilter,
          occurrenceId: "later",
          attemptedAt: "2026-11-20T20:00:00Z",
          status: "uncertain" as const,
          settledAt: null,
        },
      ],
    };
    const expired = expireUncertainAttempts(target, state, now);
    expect(expired.attempts[1]?.status).toBe("unconfirmed");
    vi.useFakeTimers({ now: Date.parse("2026-11-15T19:59:00Z") });
    expect(promotionModerationHold(expired)).toContain("2026-11-15T20:00:00");
    expect(promotionRunBlocked({ ...expired, paused: false })).toBe(true);
    vi.setSystemTime(Date.parse("2026-11-15T20:00:00Z"));
    expect(promotionModerationHold(expired)).toBeNull();
    expect(promotionModerationHold({ ...expired, targetId: "pmc" })).toContain(
      "review the removal",
    );
    vi.useRealTimers();
  });

  it("keeps longer cooldowns and unresolved effects", () => {
    const state = {
      ...paused,
      nextEligibleAt: "2026-12-15T00:00:00Z",
      blockedReason:
        "Submission outcome uncertain; reconcile the remote result",
      attempts: [
        ...paused.attempts,
        {
          ...previousFilter,
          occurrenceId: "unresolved",
          status: "uncertain" as const,
          settledAt: null,
        },
      ],
    };
    const resumed = resumePausedRedditPromotionAt(
      target,
      state,
      notBefore,
      now,
    );
    expect(resumed.nextEligibleAt).toBe(state.nextEligibleAt);
    expect(resumed.attempts).toBe(state.attempts);
    expect(resumed.blockedReason).toBe(state.blockedReason);
    expect(promotionRunBlocked(resumed)).toBe(true);
  });

  it("requires a future deadline, a paused target, and settled ownership", () => {
    expect(() =>
      resumePausedRedditPromotionAt(
        target,
        paused,
        notBefore,
        Date.parse(notBefore),
      ),
    ).toThrow("future");
    expect(() =>
      resumePausedRedditPromotionAt(
        target,
        { ...paused, paused: false },
        notBefore,
        now,
      ),
    ).toThrow("Pause the target");
    expect(() =>
      resumePausedRedditPromotionAt(
        target,
        { ...paused, lock: { occurrenceId: "live", acquiredAt: notBefore } },
        notBefore,
        now,
      ),
    ).toThrow("owning execution");
    expect(() =>
      resumePausedRedditPromotionAt(
        { ...target, action: "reply" },
        paused,
        notBefore,
        now,
      ),
    ).toThrow("standalone Reddit target");
  });

  it("rejects a malformed timestamp or a deadline without an exact resume target", () => {
    expect(
      PromotionControlSchema.safeParse({
        operation: "resume",
        targetId: target.id,
        notBefore,
      }).success,
    ).toBe(true);
    for (const input of [
      { operation: "resume", notBefore },
      { operation: "pause", targetId: target.id, notBefore },
      { operation: "resume", targetId: target.id, notBefore: "tomorrow" },
    ]) {
      expect(PromotionControlSchema.safeParse(input).success).toBe(false);
    }
  });
});
