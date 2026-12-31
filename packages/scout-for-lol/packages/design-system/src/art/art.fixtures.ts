import type { ArtPerson, GameResult } from "./rings.tsx";
import type { ArtPlace } from "./land.tsx";

/** Made-up people and games for the stories and tests. */
export const server: readonly ArtPerson[] = [
  { id: "riverquartz", value: 31 },
  { id: "northstar", value: 27, you: true },
  { id: "tidalwren", value: 22 },
  { id: "oakheart", value: 16 },
  { id: "vesper", value: 12 },
];

export const friends: readonly ArtPerson[] = [
  { id: "northstar", value: 14, you: true },
  { id: "riverquartz", value: 22 },
  { id: "tidalwren", value: 16 },
  { id: "oakheart", value: 11 },
  { id: "vesper", value: 4 },
];

/** You have played far less than your friends, so you leave one trail. */
export const rarelyPlaying: readonly ArtPerson[] = [
  { id: "northstar", value: 1, you: true },
  { id: "riverquartz", value: 100 },
  { id: "tidalwren", value: 60 },
];

export const visitors: readonly ArtPerson[] = [
  { id: "northstar", value: 30, you: true },
  { id: "riverquartz", value: 31 },
  { id: "tidalwren", value: 14 },
];

export function crowd(count: number): readonly ArtPerson[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `player-${String(index)}`,
    value: 60 - (index * 53) / Math.max(1, count),
    you: index === count - 2,
  }));
}

export const lastTen: readonly GameResult[] = [
  "win",
  "loss",
  "win",
  "win",
  "loss",
  "win",
  "win",
  "win",
  "loss",
  "win",
];

export const places: readonly ArtPlace[] = [
  { id: "ahri", value: 20, found: true },
  { id: "orianna", value: 12 },
  { id: "syndra", value: 9 },
  { id: "viktor", value: 7 },
];
