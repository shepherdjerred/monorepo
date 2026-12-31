import { describe, expect, test } from "vitest";
import { DiscordGuildIdSchema, LeaguePuuidSchema } from "@scout-for-lol/data";
import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import {
  activeDareTargetPuuids,
  matchHistoryReadCount,
  selectMatchPollAccounts,
  unavailableRequiredPuuids,
} from "#src/league/tasks/postmatch/match-discovery-selection.ts";

const NOW = new Date("2026-09-01T12:00:00.000Z");

function puuid(label: string) {
  return LeaguePuuidSchema.parse(label.padEnd(78, "x"));
}

function account(
  rawPuuid: string,
  lastCheckedAt: Date | undefined,
): PollableRiotAccount {
  return {
    puuid: LeaguePuuidSchema.parse(rawPuuid),
    region: "AMERICA_NORTH",
    serverIds: [DiscordGuildIdSchema.parse("123456789012345678")],
    lastMatchTime: new Date("2026-08-01T12:00:00.000Z"),
    lastCheckedAt,
    lastLiveCheckedAt: undefined,
  };
}

describe("post-match discovery selection", () => {
  test("retains the full contract evidence bound for mandatory Dare accounts", () => {
    expect(matchHistoryReadCount(true)).toBe(100);
    expect(matchHistoryReadCount(false)).toBe(5);
  });

  test("polls every active Dare account outside ordinary eligibility and caps", () => {
    const recentlyChecked = new Date(NOW.getTime() - 60_000);
    const dareA = puuid("dare-a");
    const dareB = puuid("dare-b");
    const selected = selectMatchPollAccounts({
      accounts: [
        account(puuid("ordinary-old"), undefined),
        account(dareB, recentlyChecked),
        account(dareA, recentlyChecked),
      ],
      requiredPuuids: new Set([dareA, dareB]),
      currentTime: NOW,
      ordinaryLimit: 1,
    });

    expect(selected.map((candidate) => candidate.puuid)).toEqual([
      dareA,
      dareB,
    ]);
  });

  test("identifies a frozen Dare account that is no longer configured", () => {
    const missing = puuid("missing");
    expect(
      unavailableRequiredPuuids({
        accounts: [account(puuid("available"), undefined)],
        requiredPuuids: new Set([missing]),
      }),
    ).toEqual([missing]);
  });

  test("checks per-guild tracking when serverId is provided so another guild cannot mask an untracked Dare target", () => {
    const guildA = DiscordGuildIdSchema.parse("111111111111111111");
    const guildB = DiscordGuildIdSchema.parse("222222222222222222");
    const target = puuid("guild-b-only");
    const trackedInBOnly: PollableRiotAccount = {
      puuid: target,
      region: "AMERICA_NORTH",
      serverIds: [guildB],
      lastMatchTime: new Date("2026-08-01T12:00:00.000Z"),
      lastCheckedAt: undefined,
      lastLiveCheckedAt: undefined,
    };

    expect(
      unavailableRequiredPuuids({
        accounts: [trackedInBOnly],
        requiredPuuids: new Set([target]),
        serverId: guildB,
      }),
    ).toEqual([]);
    expect(
      unavailableRequiredPuuids({
        accounts: [trackedInBOnly],
        requiredPuuids: new Set([target]),
        serverId: guildA,
      }),
    ).toEqual([target]);
  });

  test("parses every frozen account for active-target prioritization", () => {
    expect(
      activeDareTargetPuuids([
        {
          accounts: JSON.stringify([
            {
              puuid: puuid("one"),
              trackingStartedAt: "2026-08-01T00:00:00.000Z",
            },
            {
              puuid: puuid("two"),
              trackingStartedAt: "2026-08-02T00:00:00.000Z",
            },
          ]),
        },
      ]),
    ).toEqual(new Set([puuid("one"), puuid("two")]));
  });
});
