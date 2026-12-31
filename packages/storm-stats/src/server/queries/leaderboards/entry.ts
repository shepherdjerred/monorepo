import type { Database } from "bun:sqlite";

/** One person on a board, before the data rules and the cut. */
export type Entry = {
  readonly uuid: string;
  readonly name: string;
  readonly value: number;
  /** Larger is better, in order. Used when two values are equal. */
  readonly tiebreak?: readonly number[];
  readonly details?: Readonly<Record<string, number | string | null>>;
};

export type Board = (db: Database, now: Date) => Entry[];

/**
 * Highest first. A tie goes to the tie-break numbers, then the name, then the
 * id, so every read gives the same places.
 */
export function compareEntries(a: Entry, b: Entry): number {
  const numbers = [a.value, ...(a.tiebreak ?? [])];
  const others = [b.value, ...(b.tiebreak ?? [])];
  for (const [index, number] of numbers.entries()) {
    const difference = (others[index] ?? 0) - number;
    if (difference !== 0) return difference;
  }
  return a.name.localeCompare(b.name) || a.uuid.localeCompare(b.uuid);
}
