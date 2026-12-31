/**
 * History and the model know a merchant, not why this row was filed as it is or
 * what its account is for. They may fill a gap or agree, never overrule.
 */

import { purposeOfName } from "@shepherdjerred/finance/engine/flows.ts";
import type {
  CategorizationDecision,
  EnrichmentTransactionInput,
} from "./types.ts";

function whyAPersonDecides(
  tx: EnrichmentTransactionInput,
  proposed: string,
): string | null {
  const current = tx.category ?? null;
  if (current !== null && current.toLowerCase() !== proposed.toLowerCase()) {
    return `Already filed as ${current}.`;
  }
  const isSpending =
    purposeOfName(proposed) === "expense" && tx.amountCents < 0n;
  return isSpending && tx.holdsInvestments === true
    ? "Spending from an investment account is unusual."
    : null;
}

/** Turns an approval that would overrule something into a suggestion. */
export function leaveToAPerson(
  tx: EnrichmentTransactionInput,
  decision: CategorizationDecision,
): CategorizationDecision {
  const { category, categoryId: _categoryId, ...rest } = decision;
  if (category === undefined || decision.status !== "auto_approved") {
    return decision;
  }
  const why = whyAPersonDecides(tx, category);
  return why === null
    ? decision
    : {
        ...rest,
        status: "review",
        suggestedCategory: category,
        reasoning: `${why} ${decision.reasoning ?? ""}`.trim(),
      };
}
