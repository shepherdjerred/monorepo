import {
  RawMatchSchema,
  RiotMatchIdSchema,
  type RawMatch,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { loadRawMatchFixture } from "#src/testing/report-lake/raw-capture-fixtures.ts";
import { testPuuid } from "#src/testing/test-ids.ts";
import type {
  PersonalObject,
  PersonalObjectStore,
} from "#src/league/personal/personal-object-store.ts";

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

/** The bucket in memory, with a step to run while a file is being written. */
export class MemoryPersonalObjects implements PersonalObjectStore {
  readonly files = new Map<string, Uint8Array>();
  readonly modified = new Map<string, Date>();
  duringPut: (() => Promise<void>) | undefined;
  beforeDelete: ((objectKey: string) => Promise<void>) | undefined;

  async put(object: PersonalObject): Promise<void> {
    const during = this.duringPut;
    this.duringPut = undefined;
    await during?.();
    this.files.set(object.objectKey, object.bytes);
  }

  async read(
    objectKey: string,
    _abortSignal?: AbortSignal,
  ): Promise<Uint8Array | null> {
    return await Promise.resolve(this.files.get(objectKey) ?? null);
  }

  async delete(objectKey: string): Promise<void> {
    await this.beforeDelete?.(objectKey);
    this.files.delete(objectKey);
  }

  async *list(prefix: string) {
    for (const key of this.files.keys()) {
      if (!key.startsWith(prefix)) continue;
      yield await Promise.resolve({
        key,
        lastModified: this.modified.get(key) ?? new Date(0),
      });
    }
  }
}
