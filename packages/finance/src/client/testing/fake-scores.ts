/** Made-up credit scores that browser tests can add to and correct. */

import {
  BUREAUS,
  latestByBureau,
  scoreChange,
} from "@shepherdjerred/finance/engine/credit-scores.ts";
import type {
  CreditScores,
  NewScore,
  ScoreEntry,
} from "@shepherdjerred/finance/server/credit/scores.ts";

const FIRST: readonly ScoreEntry[] = [
  ["a", "equifax", "FICO 8", 701, "2030-02-10"],
  ["b", "experian", "FICO 8", 690, "2030-02-10"],
  ["c", "equifax", "FICO 8", 712, "2030-04-10"],
  ["d", "experian", "VantageScore 3.0", 655, "2030-04-10"],
].map(([id, bureau, model, score, asOf]) => ({
  id: String(id),
  bureau: bureau === "equifax" ? "equifax" : "experian",
  model: String(model),
  score: Number(score),
  asOf: String(asOf),
  source: "Example Site",
}));

export function createFakeScores(today: string) {
  let entries = FIRST;
  const byDate = () => entries.toSorted((a, b) => a.asOf.localeCompare(b.asOf));
  return {
    get(): CreditScores {
      const sorted = byDate();
      const newest = latestByBureau(sorted);
      return {
        today,
        bureaus: BUREAUS.map((bureau) => {
          const latest = newest.get(bureau);
          return {
            bureau,
            latest:
              latest === undefined
                ? null
                : { ...latest, change: scoreChange(sorted, latest) },
            isOld: false,
          };
        }),
        entries: sorted.toReversed(),
      };
    },
    add(scores: readonly NewScore[]) {
      const added = scores.map((score, index) => ({
        ...score,
        id: `new-${String(entries.length + index)}`,
      }));
      entries = [...entries, ...added];
      return { ids: added.map(({ id }) => id) };
    },
    correct(score: ScoreEntry) {
      entries = entries.map((entry) => (entry.id === score.id ? score : entry));
    },
    remove(id: string) {
      entries = entries.filter((entry) => entry.id !== id);
    },
    clear() {
      entries = [];
    },
  };
}
