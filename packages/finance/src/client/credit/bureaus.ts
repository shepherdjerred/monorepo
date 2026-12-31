import type { ChartLine } from "@shepherdjerred/finance/client/shell/line-chart.tsx";
import {
  type Bureau,
  BUREAUS,
} from "@shepherdjerred/finance/engine/credit-scores.ts";
import type { ScoreEntry } from "@shepherdjerred/finance/server/credit/scores.ts";

export const BUREAU_NAMES: Readonly<Record<Bureau, string>> = {
  equifax: "Equifax",
  experian: "Experian",
  transunion: "TransUnion",
};

const COLORS: Readonly<Record<Bureau, string>> = {
  equifax: "--pay",
  experian: "--sale",
  transunion: "--spending",
};

/**
 * One line for each bureau and model: another model is another scale. A month
 * nobody entered stays empty. `entries` is newest first.
 */
export function scoreLines(
  entries: readonly ScoreEntry[],
  months: readonly string[],
): readonly ChartLine[] {
  return BUREAUS.flatMap((bureau) => {
    const byModel = Map.groupBy(
      entries.filter((entry) => entry.bureau === bureau),
      (entry) => entry.model,
    );
    return [...byModel].map(([model, ofModel], index) => ({
      name: `${BUREAU_NAMES[bureau]}, ${model}`,
      shortName:
        index === 0
          ? BUREAU_NAMES[bureau]
          : `${BUREAU_NAMES[bureau]} ${model.replace("VantageScore", "Vantage")}`,
      color: COLORS[bureau],
      isDashed: index > 0,
      values: months.map(
        (month) =>
          ofModel.find((entry) => entry.asOf.startsWith(month))?.score ?? null,
      ),
    }));
  }).filter((line) => line.values.some((value) => value !== null));
}
