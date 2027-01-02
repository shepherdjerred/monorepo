import type { Database } from "bun:sqlite";
import type { HighlightsResponse } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import { recordHighlight, winHighlight } from "./arena.ts";
import { RARITY, type Candidate, type HighlightSource } from "./candidate.ts";
import { eventHighlight } from "./event.ts";
import { forgeHighlight } from "./forge.ts";
import { matchHighlight } from "./match.ts";
import { peakHighlight } from "./peak.ts";
import { biggestTownHighlight, newTownHighlight } from "./town.ts";

const SHOWN = 5;

const SOURCES: readonly HighlightSource[] = [
  eventHighlight,
  forgeHighlight,
  recordHighlight,
  peakHighlight,
  newTownHighlight,
  winHighlight,
  matchHighlight,
  biggestTownHighlight,
];

/** Kinds that read alike, so two of one group don't sit side by side. */
const GROUPS: Readonly<Record<Candidate["kind"], string>> = {
  event: "event",
  forge: "forge",
  record: "arena",
  win: "arena",
  peak: "peak",
  newTown: "town",
  biggestTown: "town",
  match: "match",
};

/**
 * A running event leads. The rest go newest first, the rarer of one day
 * first. One that would follow another of its group waits for the next place,
 * and is left out when nothing else can go between them.
 */
export function arrange(candidates: readonly Candidate[]): Candidate[] {
  const waiting = candidates.toSorted(
    (a, b) =>
      Number(b.kind === "event") - Number(a.kind === "event") ||
      b.day.localeCompare(a.day) ||
      RARITY[a.kind] - RARITY[b.kind],
  );
  const shown: Candidate[] = [];
  while (shown.length < SHOWN) {
    const last = shown.at(-1);
    const index = waiting.findIndex(
      ({ kind, highlight }) =>
        (last === undefined || GROUPS[kind] !== GROUPS[last.kind]) &&
        // A town can be both new and the biggest; it is told once.
        shown.every(
          (other) =>
            GROUPS[other.kind] !== "town" ||
            other.highlight.href !== highlight.href,
        ),
    );
    if (index === -1) break;
    shown.push(...waiting.splice(index, 1));
  }
  return shown;
}

export function loadHighlights(db: Database, now: Date): HighlightsResponse {
  const candidates = SOURCES.flatMap((source) => source(db, now) ?? []);
  return { highlights: arrange(candidates).map(({ highlight }) => highlight) };
}
