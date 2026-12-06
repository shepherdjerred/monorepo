import type { LedgerEventSummary } from "./contract.ts";

const actions = new Intl.ListFormat("en", { type: "conjunction" });

export function completedTurns(
  events: readonly LedgerEventSummary[],
  throughSeq: number,
) {
  const byTurn = new Map<number, Set<string>>();
  const recaps = [];
  for (const event of events) {
    if (event.rolledBack || event.seq > throughSeq) continue;
    const parts = byTurn.get(event.turnStart) ?? new Set<string>();
    if (event.recap !== null) parts.add(event.recap);
    if (event.endsTurn) {
      const description = parts.size > 0 ? actions.format(parts) : "passed";
      recaps.push({
        start: event.turnStart,
        number: event.turnNumber,
        faction: event.turnFaction,
        text: event.turnOwner + " " + description + ".",
      });
      byTurn.delete(event.turnStart);
    } else byTurn.set(event.turnStart, parts);
  }
  return recaps.slice(-3).reverse();
}
