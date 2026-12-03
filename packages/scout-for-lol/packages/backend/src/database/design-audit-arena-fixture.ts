import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  LeaguePuuidSchema,
  type DiscordAccountId,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import type { TestLakeMatchFact } from "#src/testing/report-lake/rows.ts";

/**
 * The Match page's Arena audit game: eight duos, the audit player in the one
 * that placed second. Subteam ids are not placements, so the page has to sort
 * by placement rather than read the subteams in id order.
 */
export const DESIGN_AUDIT_ARENA_MATCH_ID: RiotMatchId =
  RiotMatchIdSchema.parse("NA1_9500000101");

/** Older than 30 days, so the page shows the date, not "N days ago". */
const CREATED_AT = new Date("2026-01-02T12:00:00.000Z");
const ARENA_QUEUE_ID = 1700;
const VIEWER_SUBTEAM = 3;
/** Placement by subteam id (index 0 is subteam 1). The top four win. */
const PLACEMENT_BY_SUBTEAM = [4, 6, 2, 8, 1, 5, 3, 7] as const;

const CHAMPIONS = [
  { id: 103, name: "Ahri" },
  { id: 222, name: "Jinx" },
  { id: 86, name: "Garen" },
  { id: 99, name: "Lux" },
  { id: 157, name: "Yasuo" },
  { id: 89, name: "Leona" },
  { id: 22, name: "Ashe" },
  { id: 412, name: "Thresh" },
  { id: 122, name: "Darius" },
  { id: 254, name: "Vi" },
  { id: 145, name: "Kaisa" },
  { id: 40, name: "Janna" },
  { id: 64, name: "LeeSin" },
  { id: 238, name: "Zed" },
  { id: 37, name: "Sona" },
  { id: 63, name: "Brand" },
] as const;

/** One seat of the lobby: participants 1 to 16, two to a subteam. */
type Seat = Omit<TestLakeMatchFact, "playerId" | "playerAlias" | "puuid">;

function seat(index: number): Seat {
  const subteamId = Math.floor(index / 2) + 1;
  const placement = PLACEMENT_BY_SUBTEAM[subteamId - 1];
  const champion = CHAMPIONS[index];
  if (placement === undefined || champion === undefined) {
    throw new Error(`Arena audit seat ${index.toString()} is out of range`);
  }
  return {
    matchId: DESIGN_AUDIT_ARENA_MATCH_ID,
    queue: "arena",
    queueId: ARENA_QUEUE_ID,
    gameMode: "CHERRY",
    mapId: 30,
    participantId: index + 1,
    // Riot pairs two duos under one team id; the page must not read it as a team.
    teamId: 100 * Math.ceil(subteamId / 2),
    teamPosition: "",
    playerSubteamId: subteamId,
    placement,
    subteamPlacement: placement,
    win: placement <= 4,
    surrendered: false,
    championId: champion.id,
    championName: champion.name,
    kills: 12 - placement + (index % 3),
    deaths: 2 + (placement % 4),
    assists: 5 + (index % 5),
    totalDamageDealtToChampions: 26_000 - placement * 1700 + index * 310,
    gameDurationSeconds: 1140,
    gameCreationAt: CREATED_AT,
  };
}

/** The Arena game's lake facts, the audit player's seat tracked and the rest not. */
export function designAuditArenaGame(viewer: {
  playerId: number;
  alias: string;
  puuid: LeaguePuuid;
  discordId: DiscordAccountId;
}): {
  matchFacts: TestLakeMatchFact[];
  untrackedMatchFacts: TestLakeMatchFact[];
} {
  const viewerIndex = (VIEWER_SUBTEAM - 1) * 2;
  const matchFacts: TestLakeMatchFact[] = [];
  const untrackedMatchFacts: TestLakeMatchFact[] = [];
  for (let index = 0; index < CHAMPIONS.length; index++) {
    const fact = seat(index);
    if (index === viewerIndex) {
      matchFacts.push({
        ...fact,
        playerId: viewer.playerId,
        playerAlias: viewer.alias,
        puuid: viewer.puuid,
        discordId: viewer.discordId,
      });
      continue;
    }
    untrackedMatchFacts.push({
      ...fact,
      playerId: 9800 + index,
      playerAlias: `Arena ${(index + 1).toString()}`,
      puuid: LeaguePuuidSchema.parse(
        `arena-${index.toString()}`.padEnd(78, "x"),
      ),
    });
  }
  return { matchFacts, untrackedMatchFacts };
}
