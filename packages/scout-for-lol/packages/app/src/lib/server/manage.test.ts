import { DiscordChannelIdSchema } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  auditPhrase,
  channelAddLines,
  channelGroups,
  channelFacts,
  competitionWhen,
  followedChannels,
  followingLine,
  type ManagedSubscription,
} from "./manage.ts";

const MATCHES = DiscordChannelIdSchema.parse("100000000000000001");
const RANKED = DiscordChannelIdSchema.parse("100000000000000002");

function sub(
  id: number,
  alias: string,
  channelId = MATCHES,
  queues: ("solo" | "flex")[] = [],
): ManagedSubscription {
  return {
    subscriptionId: id * 10 + Number(channelId === RANKED),
    channelId,
    filters:
      queues.length === 0
        ? null
        : { version: 1, filters: [{ type: "queue", queues }] },
    isMuted: false,
    player: { id, alias, discordId: null },
  };
}

describe("managed server", () => {
  test("counts each player once across channels", () => {
    const subs = [sub(1, "Ada"), sub(1, "Ada", RANKED), sub(2, "Bo")];
    expect(followingLine(subs)).toBe("Scout follows 2 players in 2 channels.");
    expect(followingLine([])).toBe("Scout follows nobody here yet.");
  });

  test("groups by channel, named, with unknown channels kept", () => {
    const groups = followedChannels(
      [sub(1, "Ada", RANKED), sub(2, "Bo")],
      [{ id: MATCHES, name: "match-reports" }],
    );
    expect(groups.map((group) => group.label)).toEqual([
      "#match-reports",
      `channel ${RANKED}`,
    ]);
  });

  test("says which games only when everyone shares one filter", () => {
    expect(channelFacts([sub(1, "Ada"), sub(2, "Bo")])).toBe(
      "2 players. Every game.",
    );
    expect(channelFacts([sub(1, "Ada", MATCHES, ["solo"])])).toBe(
      "1 player. Ranked solo.",
    );
    expect(channelFacts([sub(1, "Ada", MATCHES, ["solo"]), sub(2, "Bo")])).toBe(
      "2 players.",
    );
  });

  test("words competition timing and audit entries", () => {
    const now = Date.UTC(2026, 0, 1);
    expect(
      competitionWhen(
        {
          status: "ACTIVE",
          startDate: new Date(now),
          endDate: new Date(now + 9 * 86_400_000),
        },
        now,
      ),
    ).toBe("Ends in 9 days");
    expect(auditPhrase("SUBSCRIPTION_ADD", { alias: "Sable" })).toBe(
      "added Sable",
    );
    expect(
      auditPhrase("PLAYER_RENAME", { previousAlias: "A", newAlias: "B" }),
    ).toBe("renamed A to B");
    expect(
      auditPhrase("SUBSCRIPTION_SET_MUTED", { alias: "Bo", isMuted: false }),
    ).toBe("unmuted Bo");
  });

  test("offers followed channels first, then by category", () => {
    const groups = channelGroups(
      [
        { id: "1", name: "zed", categoryName: "Games" },
        { id: "2", name: "lobby" },
        { id: "3", name: "reports", categoryName: "Games" },
        { id: "4", name: "art", categoryName: "Clubs" },
      ],
      new Set(["3"]),
    );
    expect(groups.map((group) => group.label)).toEqual([
      "Scout posts here",
      "Other channels",
      "Clubs",
      "Games",
    ]);
  });

  test("says which channels took and which did not", () => {
    const lines = channelAddLines(
      [
        { channelId: MATCHES, alias: "Ada", outcome: "added" },
        { channelId: MATCHES, alias: "Bo", outcome: "already" },
        {
          channelId: RANKED,
          alias: "Ada",
          outcome: "failed",
          reason: "offline",
        },
      ],
      [{ id: MATCHES, name: "one" }],
    );
    expect(lines).toEqual([
      {
        channelId: MATCHES,
        failed: false,
        text: "#one: added Ada, Bo already there",
      },
      {
        channelId: RANKED,
        failed: true,
        text: `channel ${RANKED}: Ada not added (offline)`,
      },
    ]);
  });
});
