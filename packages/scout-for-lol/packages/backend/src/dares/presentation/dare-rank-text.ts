import {
  rankToSimpleString,
  rankToString,
  type DareActivation,
  type DareSqlEvidence,
} from "@scout-for-lol/data";

export function rankGoalTarget(
  goal: Extract<DareActivation, { kind: "rank" }>["goal"],
): string {
  if (goal.kind === "gain") {
    return `${goal.normalizedLp.toString()} normalized LP`;
  }
  const rank = {
    tier: goal.tier,
    division: goal.division,
    lp: goal.lp ?? 0,
    wins: 0,
    losses: 0,
  };
  return goal.lp === undefined ? rankToSimpleString(rank) : rankToString(rank);
}

export function rankGainText(delta: number | null): string {
  if (delta === null) return "new ranked season, no LP gain to compare";
  return `${delta >= 0 ? "+" : ""}${delta.toString()} normalized LP`;
}

export type ProgressDirection = "advance" | "regression" | "evidence";

export function directionOf(regressed: boolean): ProgressDirection {
  return regressed ? "regression" : "advance";
}

/** Neither way when a gain on either side is unknown. */
export function rankDirection(
  latest: DareSqlEvidence,
  previous: DareSqlEvidence | null,
): ProgressDirection {
  const now = rankDelta(latest);
  const before = rankDelta(previous);
  if (now === null || before === null) return "evidence";
  return directionOf(now < before);
}

function rankDelta(evidence: DareSqlEvidence | null): number | null {
  let total = 0;
  for (const { normalizedDelta } of evidence?.rank?.targets ?? []) {
    if (normalizedDelta === null) return null;
    total += normalizedDelta;
  }
  return total;
}
