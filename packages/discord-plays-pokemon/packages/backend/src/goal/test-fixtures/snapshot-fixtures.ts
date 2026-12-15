import type { ParsedPartyMon } from "#src/game/events/pokemon-struct.ts";
import type { GameSnapshot } from "#src/game/events/types.ts";

export function makeTestMon(
  personality: number,
  species: number,
): ParsedPartyMon {
  return {
    personality,
    otId: 7,
    species,
    level: 5,
    hp: 20,
    maxHp: 20,
    isEgg: false,
    nickname: `MON-${String(personality)}`,
  };
}

export function makeTestSnapshot(
  party: readonly ParsedPartyMon[],
  ownedBits: readonly number[],
): GameSnapshot {
  const dexOwned = new Uint8Array(52);
  for (const bit of ownedBits) {
    const byteIndex = Math.floor(bit / 8);
    const byte = dexOwned[byteIndex];
    if (byte === undefined) {
      throw new Error(`owned bit ${String(bit)} is out of range`);
    }
    dexOwned[byteIndex] = byte | (1 << (bit % 8));
  }
  return {
    party,
    badges: Array.from({ length: 8 }, () => false),
    dexOwned,
    caughtMonSpecies: 0,
    caughtMonShiny: false,
  };
}
