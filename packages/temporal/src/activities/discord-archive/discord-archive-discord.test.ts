import { describe, expect, test } from "vitest";
import { GuildInventorySchema } from "#shared/discord-archive/discord-archive-schemas.ts";
import { DiscordApiChannelSchema } from "#shared/discord-archive/discord-api-schemas.ts";
import {
  assertPreviouslyCapturedThreadParentsReadable,
  discordGuildMemberPath,
} from "./discord-archive-discord.ts";
import {
  effectiveChannelPermissions,
  scopeEntry,
} from "./discord-archive-scope.ts";
import { requireMessageContentIntent } from "#shared/discord-archive/discord-rest-client.ts";

const VIEW_AND_HISTORY = String((1n << 10n) | (1n << 16n));

function channel(input?: {
  type?: 0 | 11 | 12 | 15 | 20;
  overwrites?: {
    id: string;
    type: 0 | 1;
    allow: string;
    deny: string;
  }[];
}) {
  return DiscordApiChannelSchema.parse({
    id: "456",
    guild_id: "123",
    parent_id: null,
    name: "public",
    type: input?.type ?? 0,
    permission_overwrites: input?.overwrites ?? [],
  });
}

describe("Glitter Discord inventory permissions", () => {
  test("requires both View Channel and Read Message History", () => {
    const permissions = effectiveChannelPermissions({
      guildId: "123",
      botUserId: "999",
      roleIds: [],
      guildRoles: [{ id: "123", permissions: VIEW_AND_HISTORY }],
      channel: channel(),
    });
    expect(
      (permissions & BigInt(VIEW_AND_HISTORY)) === BigInt(VIEW_AND_HISTORY),
    ).toBe(true);

    const entry = scopeEntry({
      guildId: "123",
      botUserId: "999",
      memberRoleIds: [],
      guildRoles: [{ id: "123", permissions: VIEW_AND_HISTORY }],
      denylist: new Set(),
      discoveredAt: "2026-07-26T00:00:00.000Z",
      channel: channel(),
      permissionChannel: channel(),
    });
    expect(entry.scopeDecision).toBe("include");
  });

  test("channel overwrite denial excludes an otherwise visible channel", () => {
    const entry = scopeEntry({
      guildId: "123",
      botUserId: "999",
      memberRoleIds: [],
      guildRoles: [{ id: "123", permissions: VIEW_AND_HISTORY }],
      denylist: new Set(),
      discoveredAt: "2026-07-26T00:00:00.000Z",
      channel: channel({
        overwrites: [
          {
            id: "123",
            type: 0,
            allow: "0",
            deny: String(1n << 16n),
          },
        ],
      }),
      permissionChannel: channel({
        overwrites: [
          {
            id: "123",
            type: 0,
            allow: "0",
            deny: String(1n << 16n),
          },
        ],
      }),
    });
    expect(entry.scopeDecision).toBe("exclude-no-history-permission");
  });

  test("private threads are excluded even with administrator visibility", () => {
    const entry = scopeEntry({
      guildId: "123",
      botUserId: "999",
      memberRoleIds: [],
      guildRoles: [{ id: "123", permissions: "8" }],
      denylist: new Set(),
      discoveredAt: "2026-07-26T00:00:00.000Z",
      channel: channel({ type: 12 }),
      permissionChannel: channel(),
    });
    expect(entry.scopeDecision).toBe("exclude-private-thread");
  });

  test("undocumented channel type 20 parses and is a non-message channel", () => {
    const type20 = channel({ type: 20 });
    expect(type20.type).toBe(20);
    expect(
      scopeEntry({
        guildId: "123",
        botUserId: "999",
        memberRoleIds: [],
        guildRoles: [{ id: "123", permissions: VIEW_AND_HISTORY }],
        denylist: new Set<string>(),
        discoveredAt: "2026-07-26T00:00:00.000Z",
        channel: type20,
        permissionChannel: type20,
      }).scopeDecision,
    ).toBe("exclude-non-message-channel");
  });

  test("unrecognized channel types still fail loudly", () => {
    expect(() =>
      DiscordApiChannelSchema.parse({
        id: "456",
        guild_id: "123",
        parent_id: null,
        name: "public",
        type: 21,
        permission_overwrites: [],
      }),
    ).toThrow();
  });

  test("forum parents are inventory-only while their public threads are included", () => {
    const base = {
      guildId: "123",
      botUserId: "999",
      memberRoleIds: [],
      guildRoles: [{ id: "123", permissions: VIEW_AND_HISTORY }],
      denylist: new Set<string>(),
      discoveredAt: "2026-07-26T00:00:00.000Z",
    };
    expect(
      scopeEntry({
        ...base,
        channel: channel({ type: 15 }),
        permissionChannel: channel({ type: 15 }),
      }).scopeDecision,
    ).toBe("exclude-non-message-channel");
    expect(
      scopeEntry({
        ...base,
        channel: channel({ type: 11 }),
        permissionChannel: channel(),
      }).scopeDecision,
    ).toBe("include");
  });

  test("public threads use their parent channel's permission overwrites", () => {
    const entry = scopeEntry({
      guildId: "123",
      botUserId: "999",
      memberRoleIds: [],
      guildRoles: [{ id: "123", permissions: "0" }],
      denylist: new Set(),
      discoveredAt: "2026-07-26T00:00:00.000Z",
      channel: channel({ type: 11 }),
      permissionChannel: channel({
        overwrites: [
          {
            id: "123",
            type: 0,
            allow: VIEW_AND_HISTORY,
            deny: "0",
          },
        ],
      }),
    });
    expect(entry.scopeDecision).toBe("include");
  });
});

describe("Glitter Discord content preflight", () => {
  test("looks up the bot's guild member by its snowflake", () => {
    expect(discordGuildMemberPath({ guildId: "123", botUserId: "999" })).toBe(
      "/guilds/123/members/999",
    );
  });

  test("accepts either enabled Message Content application flag", () => {
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "123",
        flagsNew: String(1 << 19),
        requireGuildMembers: false,
      }),
    ).not.toThrow();
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "123",
        flags: 1 << 18,
        requireGuildMembers: false,
      }),
    ).not.toThrow();
  });

  test("rejects disabled content access and mismatched identities", () => {
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "123",
        flagsNew: "0",
        requireGuildMembers: false,
      }),
    ).toThrow("Message Content intent is not enabled");
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "456",
        flagsNew: String(1 << 19),
        requireGuildMembers: false,
      }),
    ).toThrow("does not match bot user");
  });

  test("does not require the Server Members intent unless structure is captured", () => {
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "123",
        flagsNew: String(1 << 18),
        requireGuildMembers: false,
      }),
    ).not.toThrow();
  });

  test("requires GATEWAY_GUILD_MEMBERS or its limited form for structure capture", () => {
    for (const members of [1 << 14, 1 << 15]) {
      expect(() =>
        requireMessageContentIntent({
          applicationId: "123",
          botUserId: "123",
          flagsNew: String(members | (1 << 18)),
          requireGuildMembers: true,
        }),
      ).not.toThrow();
    }
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "123",
        flags: 1 << 18,
        requireGuildMembers: true,
      }),
    ).toThrow("Server Members intent");
  });

  test("still requires Message Content when structure is captured", () => {
    expect(() =>
      requireMessageContentIntent({
        applicationId: "123",
        botUserId: "123",
        flagsNew: String(1 << 14),
        requireGuildMembers: true,
      }),
    ).toThrow("Message Content intent is not enabled");
  });
});

describe("Glitter Discord retained forum scope", () => {
  const baselineInventory = GuildInventorySchema.parse({
    schemaVersion: 1,
    guildId: "123",
    guildSlug: "glitter-boys",
    guildName: "Glitter Boys",
    discoveredAt: "2026-07-26T00:00:00.000Z",
    denylistedChannelIds: [],
    entries: [
      {
        guildId: "123",
        channelId: "789",
        parentId: "456",
        name: "archived-public-thread",
        type: 11,
        archived: true,
        locked: false,
        scopeDecision: "include",
        discoveredAt: "2026-07-26T00:00:00.000Z",
      },
    ],
    sha256: "a".repeat(64),
  });

  function assertParents(input: {
    parent?: ReturnType<typeof channel>;
    denylist?: ReadonlySet<string>;
  }): void {
    assertPreviouslyCapturedThreadParentsReadable({
      guildId: "123",
      botUserId: "999",
      roleIds: [],
      guildRoles: [{ id: "123", permissions: VIEW_AND_HISTORY }],
      denylist: input.denylist ?? new Set(),
      baselineInventory,
      channelsById:
        input.parent === undefined
          ? new Map()
          : new Map([[input.parent.id, input.parent]]),
    });
  }

  test("fails before archived enumeration when a prior parent disappears", () => {
    expect(() => assertParents({})).toThrow("no longer discoverable");
  });

  test("fails when a prior parent loses history permission", () => {
    expect(() =>
      assertParents({
        parent: channel({
          type: 15,
          overwrites: [
            {
              id: "123",
              type: 0,
              allow: "0",
              deny: String(1n << 16n),
            },
          ],
        }),
      }),
    ).toThrow("lost Discord history permission");
  });

  test("allows an explicit parent denylist decision", () => {
    expect(() => assertParents({ denylist: new Set(["456"]) })).not.toThrow();
  });
});
