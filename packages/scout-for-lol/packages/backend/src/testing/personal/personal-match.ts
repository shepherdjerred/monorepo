import {
  RawMatchSchema,
  RiotMatchIdSchema,
  type RawMatch,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { loadRawMatchFixture } from "#src/testing/report-lake/raw-capture-fixtures.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

/** Seat `index`'s synthetic player in every `personalTestMatch`. */
export function personalTestPlayer(index: number) {
  return testPuuid(`personal-seat-${index.toString()}`);
}

/** The name fields a seat carries; unique text, so a test can look for it. */
export function personalTestName(index: number): string {
  return `SeatName${index.toString()}X`;
}

/** A real 16-player game where every seat is a synthetic player. */
export async function personalTestMatch(
  matchId: RiotMatchId = RiotMatchIdSchema.parse("EUW1_7100000001"),
): Promise<RawMatch> {
  const fixture = await loadRawMatchFixture();
  const participants = fixture.info.participants.map((participant, index) => ({
    ...participant,
    puuid: personalTestPlayer(index),
    riotIdGameName: personalTestName(index),
    riotIdTagline: `T${index.toString()}X`,
    summonerName: personalTestName(index),
    summonerId: `summoner-${personalTestName(index)}`,
  }));
  return RawMatchSchema.parse({
    ...fixture,
    metadata: {
      ...fixture.metadata,
      matchId,
      participants: participants.map(({ puuid }) => puuid),
    },
    info: { ...fixture.info, participants },
  });
}
