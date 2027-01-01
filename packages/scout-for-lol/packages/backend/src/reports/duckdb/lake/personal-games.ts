import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type LeaguePuuid,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { z } from "zod";

/**
 * Which saved games one lake read may see. It is the only way into the
 * personal store, and it carries the filter itself: a source built with it
 * returns rows of these games and no others, so no reader can forget to ask.
 *
 * `own` reads only the viewer's own rows. Every page that asks by player uses
 * it, so asking for someone else finds nothing, even in a game both played.
 * `game` reads all players of one saved game, for that game's own page.
 *
 * Importing this module is the permission. `personal-games.test.ts` lists the
 * modules that may.
 */
const PersonalGamesSchema = z
  .object({
    view: z.enum(["own", "game"]),
    games: z
      .array(z.object({ matchId: RiotMatchIdSchema, puuid: LeaguePuuidSchema }))
      .readonly(),
  })
  .readonly()
  .brand<"PersonalGames">();
export type PersonalGames = z.infer<typeof PersonalGamesSchema>;

/** One line of a person's list: a game, and their own account in it. */
export type ListedGame = { matchId: RiotMatchId; puuid: LeaguePuuid };

/** `list` is the viewer's own list, read from `PersonalMatch` for this request. */
export function ownPersonalGames(list: readonly ListedGame[]): PersonalGames {
  return PersonalGamesSchema.parse({ view: "own", games: list });
}

/** One whole game, or `undefined` when it isn't on the viewer's list. */
export function wholePersonalGame(
  list: readonly ListedGame[],
  matchId: RiotMatchId,
): PersonalGames | undefined {
  const games = list.filter((game) => game.matchId === matchId);
  return games.length === 0
    ? undefined
    : PersonalGamesSchema.parse({ view: "game", games });
}
