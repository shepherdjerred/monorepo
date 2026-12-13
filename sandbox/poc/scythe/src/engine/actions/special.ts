import { shuffleWithPrng } from "#engine/core/prng.ts";
import { getEncounterCard } from "#engine/data/encounters.ts";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import { canClaimObjectiveNow } from "#engine/data/objectives.ts";
import { executeEffectExpr, payCostExpr } from "#engine/rules/effects.ts";
import { getPlayer, replacePlayer } from "#engine/rules/helpers.ts";
import { grantStarIfEligible } from "#engine/rules/stars.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { CanonicalGameState, HexId } from "#engine/types/state.ts";

export function drawEncounterForHex(
  state: CanonicalGameState,
  seatIndex: number,
  hexId: HexId,
  deltas: LedgerDelta[],
): CanonicalGameState {
  let drawPile = [...state.encounterDrawPile];
  let discardPile = [...state.encounterDiscardPile];
  let prng = state.prng;

  if (drawPile.length === 0) {
    const shuffled = shuffleWithPrng(discardPile, prng);
    drawPile = [...shuffled.items];
    discardPile = [];
    prng = shuffled.nextPrng;
  }
  const cardId = drawPile.shift();
  if (cardId === undefined) {
    throw new Error("No encounter cards left in deck");
  }
  deltas.push({
    kind: "encounter",
    seatIndex,
    description: `Encounter #${String(cardId)} drawn on ${hexId}`,
    hexId,
  });
  return {
    ...state,
    prng,
    encounterDrawPile: drawPile,
    encounterDiscardPile: discardPile,
    encounterTokens: state.encounterTokens.filter((id) => id !== hexId),
    turn: {
      ...state.turn,
      pendingEncounter: {
        hexId,
        cardId,
        chosenOptions: [],
      },
    },
  };
}

function finishEncounter(state: CanonicalGameState, cardId: number) {
  return {
    encounterFinished: true,
    nextState: {
      ...state,
      encounterDiscardPile: [...state.encounterDiscardPile, cardId],
      turn: { ...state.turn, pendingEncounter: null },
    },
  };
}

export function executeEncounterChoice(
  state: CanonicalGameState,
  seatIndex: number,
  command: Extract<
    ScytheCommand,
    { readonly type: "RESOLVE_ENCOUNTER" | "FINISH_ENCOUNTER" }
  >,
  deltas: LedgerDelta[],
): {
  readonly nextState: CanonicalGameState;
  readonly encounterFinished: boolean;
} {
  const pending = state.turn.pendingEncounter;
  if (pending === null) {
    throw new Error("No pending encounter to resolve");
  }
  const player = getPlayer(state, seatIndex);
  if (command.type === "FINISH_ENCOUNTER") {
    if (player.faction !== "polania" || pending.chosenOptions.length !== 1)
      throw new Error("Only Polania may finish after one encounter option");
    return finishEncounter(state, pending.cardId);
  }
  if (pending.chosenOptions.includes(command.optionIndex)) {
    throw new Error("Cannot pick the same encounter option twice");
  }
  const maxChoices = player.faction === "polania" ? 2 : 1;
  if (pending.chosenOptions.length >= maxChoices) {
    throw new Error("Encounter option limit already reached");
  }

  const card = getEncounterCard(pending.cardId, state.config.printedCardRules);
  const opt = card.options[command.optionIndex];
  const reason = `Encounter #${String(card.id)}`;
  let next = payCostExpr(
    state,
    seatIndex,
    {
      cost: opt.cost,
      paidResourceIds: command.paidResourceIds,
      paidCombatCardIds: command.paidCombatCardIds,
      reason,
    },
    deltas,
  );
  next = executeEffectExpr(
    next,
    seatIndex,
    { effect: opt.effect, choices: command.choices, reason },
    deltas,
  );

  const nextChosen = [...pending.chosenOptions, command.optionIndex];
  const mustFinish =
    nextChosen.length >= maxChoices ||
    player.faction !== "polania" ||
    command.finishPolaniaEncounter;

  if (!mustFinish) {
    return {
      encounterFinished: false,
      nextState: {
        ...next,
        turn: {
          ...next.turn,
          pendingEncounter: {
            ...pending,
            chosenOptions: nextChosen,
          },
        },
      },
    };
  }

  return finishEncounter(next, pending.cardId);
}

export function executeClaimFactoryCard(
  state: CanonicalGameState,
  seatIndex: number,
  factoryCardId: number,
  deltas: LedgerDelta[],
): CanonicalGameState {
  if (!state.turn.pendingFactoryClaim) {
    throw new Error("No pending Factory card claim");
  }
  const p = getPlayer(state, seatIndex);
  if (p.factoryCardId !== null) {
    throw new Error("Player already owns a Factory card");
  }
  if (!state.factoryPool.includes(factoryCardId)) {
    throw new Error(`Factory card #${String(factoryCardId)} not available`);
  }
  deltas.push({
    kind: "factory",
    seatIndex,
    description: `${p.displayName} claimed Factory card #${String(factoryCardId)}`,
  });
  return {
    ...replacePlayer(state, { ...p, factoryCardId }),
    factoryPool: state.factoryPool.filter((id) => id !== factoryCardId),
    turn: {
      ...state.turn,
      pendingFactoryClaim: false,
    },
  };
}

export function executeTopFactoryCard(
  state: CanonicalGameState,
  seatIndex: number,
  command: Extract<ScytheCommand, { readonly type: "TOP_FACTORY" }>,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  if (p.factoryCardId === null) {
    throw new Error("Player does not own a Factory card");
  }
  const card = getFactoryCard(p.factoryCardId);
  const reason = `Factory #${String(card.id)}`;
  const next = payCostExpr(
    state,
    seatIndex,
    {
      cost: card.cost,
      paidResourceIds: command.paidResourceIds,
      paidCombatCardIds: command.paidCombatCardIds,
      reason,
    },
    deltas,
  );
  return executeEffectExpr(
    next,
    seatIndex,
    { effect: card.effect, choices: command.choices, reason },
    deltas,
  );
}

export function executeClaimObjective(
  state: CanonicalGameState,
  seatIndex: number,
  objectiveId: number,
  deltas: LedgerDelta[],
): CanonicalGameState {
  if (!canClaimObjectiveNow(state, seatIndex, objectiveId)) {
    throw new Error(`Objective #${String(objectiveId)} cannot be claimed now`);
  }
  const p = getPlayer(state, seatIndex);
  const remaining = p.secretObjectiveIds.filter((id) => id !== objectiveId);
  let next = replacePlayer(state, {
    ...p,
    secretObjectiveIds:
      p.faction === "saxony" && state.config.printedCardRules !== false
        ? remaining
        : [],
    completedObjectiveIds: [...p.completedObjectiveIds, objectiveId],
  });
  if (p.faction !== "saxony") {
    next = {
      ...next,
      objectiveDrawPile: [...next.objectiveDrawPile, ...remaining],
    };
  }
  next = replacePlayer(
    next,
    grantStarIfEligible(getPlayer(next, seatIndex), "objective", deltas),
  );
  deltas.push({
    kind: "star",
    seatIndex,
    description: `${p.displayName} claimed Objective #${String(objectiveId)}`,
  });
  return next;
}
