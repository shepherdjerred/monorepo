import {
  type DiscordAccountId,
  DiscordAccountIdSchema,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  type LeaguePuuid,
  LeaguePuuidSchema,
} from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";

/**
 * People to sign in as while working on what someone without a server sees.
 * None of them shares a server, even when `DEV_USER_GUILDS` gives everyone
 * else one.
 *
 * - `riot-linked`: has Discord and a linked Riot account.
 * - `nothing-linked`: has Discord and nothing else.
 * - `no-discord`: has a linked Riot account and no Discord at all.
 */
export const DevPersonaNameSchema = z.enum([
  "riot-linked",
  "nothing-linked",
  "no-discord",
]);
export type DevPersonaName = z.infer<typeof DevPersonaNameSchema>;

export type DevPersona = {
  readonly username: string;
  readonly discordId: DiscordAccountId | null;
  /** A made-up account, so nothing here is anybody's. */
  readonly riot: {
    readonly puuid: LeaguePuuid;
    readonly gameName: string;
    readonly tagLine: string;
  } | null;
};

export const DEV_PERSONAS: Readonly<Record<DevPersonaName, DevPersona>> = {
  "riot-linked": {
    username: "Dev Linked User",
    discordId: DiscordAccountIdSchema.parse("000000000000000011"),
    riot: {
      puuid: LeaguePuuidSchema.parse("dev-persona-riot-linked".padEnd(78, "0")),
      gameName: "Dev Linked",
      tagLine: "SOLO",
    },
  },
  "nothing-linked": {
    username: "Dev Unlinked User",
    discordId: DiscordAccountIdSchema.parse("000000000000000012"),
    riot: null,
  },
  "no-discord": {
    username: "Dev Riot User",
    discordId: null,
    riot: {
      puuid: LeaguePuuidSchema.parse("dev-persona-no-discord".padEnd(78, "0")),
      gameName: "Dev Riot",
      tagLine: "SOLO",
    },
  },
};

/** Whether a Discord ID belongs to one of these people. */
export function isDevPersonaDiscordId(discordId: DiscordAccountId): boolean {
  return Object.values(DEV_PERSONAS).some(
    (persona) => persona.discordId === discordId,
  );
}
