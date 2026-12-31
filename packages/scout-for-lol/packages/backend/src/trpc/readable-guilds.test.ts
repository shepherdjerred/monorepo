import { describe, expect, test } from "vitest";
import { TRPCError } from "@trpc/server";
import {
  createPermissionSet,
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  memberPermissions,
} from "@scout-for-lol/data";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import { readableGuildsWithItems } from "#src/trpc/readable-guilds.ts";

const readable = DiscordGuildIdSchema.parse("100000000000000041");
const unreadable = DiscordGuildIdSchema.parse("100000000000000042");

const memberships = () =>
  Promise.resolve(
    [readable, unreadable].map((id) => ({
      id,
      name: id,
      icon: null,
      owner: false,
      permissions: "0",
    })),
  );
const everyServer = (memberOf: readonly string[]) =>
  Promise.resolve(memberOf.map((serverId) => ({ serverId })));

const discordId = DiscordAccountIdSchema.parse("300000000000000041");
const user = {
  id: testScoutUserId(discordId),
  discordId,
  discordUsername: "readable",
  discordAvatar: null,
  discordAccessToken: null,
  discordRefreshToken: null,
  tokenExpiresAt: null,
  analyticsUserId: "analytics-readable",
  lastSeenAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("readableGuildsWithItems", () => {
  test("a member without read access gets none of that server", async () => {
    const result = await readableGuildsWithItems(
      { user, resource: "reports", rowsWithItems: everyServer },
      {
        memberships,
        resolve: (_user, guildId) =>
          Promise.resolve(
            createPermissionSet(
              guildId === readable ? memberPermissions([]) : [],
            ),
          ),
      },
    );

    expect([...result.guilds.keys()]).toEqual([readable]);
    expect(result.partial).toBe(false);
  });

  test("an expired login is not turned into a partial list", async () => {
    await expect(
      readableGuildsWithItems(
        { user, resource: "competitions", rowsWithItems: everyServer },
        {
          memberships,
          resolve: () =>
            Promise.reject(new TRPCError({ code: "UNAUTHORIZED" })),
        },
      ),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
