import type { LeaguePuuid } from "@scout-for-lol/data";

/** All that a player's games are matched by. */
export type MatchOwner = {
  id: number;
  accounts: readonly { puuid: LeaguePuuid }[];
};
