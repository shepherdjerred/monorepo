import type { Database } from "bun:sqlite";
import type { Highlight } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";

/**
 * How rare each kind is, rarest first. It breaks ties between things that
 * happened on the same day.
 */
export const RARITY = {
  event: 0,
  forge: 1,
  record: 2,
  peak: 3,
  newTown: 4,
  win: 5,
  match: 6,
  biggestTown: 7,
} as const;

export type Candidate = {
  readonly kind: keyof typeof RARITY;
  /** The Pacific day it became true. */
  readonly day: string;
  readonly highlight: Highlight;
};

/** One kind of highlight: nothing when it has nothing real to say. */
export type HighlightSource = (db: Database, now: Date) => Candidate | null;
