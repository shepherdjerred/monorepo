/** Rules for credit scores. Models use different scales, so none are mixed. */

export const BUREAUS = ["equifax", "experian", "transunion"] as const;
export type Bureau = (typeof BUREAUS)[number];

/** Models people meet on bank and bureau sites. All run from 300 to 850. */
export const SCORE_MODELS = [
  "FICO 8",
  "FICO 9",
  "FICO 10",
  "FICO 10T",
  "VantageScore 3.0",
  "VantageScore 4.0",
] as const;

type ScoreRange = { readonly min: number; readonly max: number };

const KNOWN_RANGE: ScoreRange = { min: 300, max: 850 };
/** Car and card versions of FICO use a wider scale. */
const OTHER_RANGE: ScoreRange = { min: 250, max: 900 };

export function scoreRange(model: string): ScoreRange {
  return SCORE_MODELS.some((known) => known === model)
    ? KNOWN_RANGE
    : OTHER_RANGE;
}

/** Why a score cannot be right, or null when it can. */
export function scoreProblem(model: string, score: number): string | null {
  const { min, max } = scoreRange(model);
  return Number.isInteger(score) && score >= min && score <= max
    ? null
    : `A ${model} score is a whole number from ${String(min)} to ${String(max)}.`;
}

export type ScoreReading = {
  readonly bureau: Bureau;
  readonly model: string;
  readonly score: number;
  readonly asOf: string; // YYYY-MM-DD
};

/** The newest reading of each bureau. `readings` is oldest first. */
export function latestByBureau<T extends ScoreReading>(
  readings: readonly T[],
): ReadonlyMap<Bureau, T> {
  return new Map(readings.map((reading) => [reading.bureau, reading]));
}

/**
 * Points gained since the reading before it from the same bureau and model.
 * Null when there is none: another model's score says nothing about this one.
 */
export function scoreChange<T extends ScoreReading>(
  readings: readonly T[],
  latest: T,
): { readonly points: number; readonly since: string } | null {
  const previous = readings
    .slice(0, readings.indexOf(latest))
    .findLast(
      (reading) =>
        reading.bureau === latest.bureau && reading.model === latest.model,
    );
  return previous === undefined
    ? null
    : { points: latest.score - previous.score, since: previous.asOf };
}
