import type {
  DiscordAccountId,
  DiscordGuildId,
  ScoutUserId,
} from "@scout-for-lol/data";
import type { ViewerScope } from "#src/lib/viewer/scope.ts";
import type { OwnedRiotAccount } from "#src/database/tenancy/scope.ts";

/** Someone who shares these servers with Scout. */
export function testServerViewer(input: {
  accountId: ScoutUserId;
  discordId: DiscordAccountId;
  guildIds: readonly DiscordGuildId[];
}): ViewerScope {
  return {
    accountId: input.accountId,
    discordId: input.discordId,
    discordUsername: "test-viewer",
    ownAccounts: [],
    friends: [],
    servers: {
      state: "known",
      guilds: input.guildIds.map((id) => ({
        id,
        name: "test-guild",
        icon: null,
        owner: false,
        permissions: "0",
      })),
    },
    audience: "server",
  };
}

/** Someone who shares no server, and has perhaps linked Riot accounts. */
export function testSoloViewer(input: {
  accountId: ScoutUserId;
  discordId?: DiscordAccountId;
  ownAccounts?: readonly OwnedRiotAccount[];
}): ViewerScope {
  return {
    accountId: input.accountId,
    discordId: input.discordId ?? null,
    discordUsername: "test-viewer",
    ownAccounts: input.ownAccounts ?? [],
    friends: [],
    servers: { state: "known", guilds: [] },
    audience: "solo",
  };
}
