import { allPiecesPlaced, bottomQuote } from "#engine/rules/mat-upgrades.ts";
import { executeMoveSteps } from "#engine/actions/move.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
} from "#engine/data/player-mats.ts";
import { getPlayerWorkerHexIds } from "#engine/rules/control.ts";
import {
  applyEnlistUnlock,
  applyUpgradeUnlock,
  buildStructureOnHex,
  deployMechOnHex,
  spendControlledResources,
  triggerEnlistNeighbors,
} from "#engine/rules/helpers-board.ts";
import {
  adjustPlayerStats,
  discardCombatCards,
  getPlayer,
  replacePlayer,
} from "#engine/rules/helpers.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type {
  BottomActionId,
  CanonicalGameState,
} from "#engine/types/state.ts";

function getBottomCostAndReward(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: number,
): {
  readonly action: BottomActionId;
  readonly cost: number;
  readonly coinReward: number;
} {
  const player = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[player.playerMat].sections[sectionIndex];
  if (sec === undefined) {
    throw new Error(`Invalid sectionIndex ${String(sectionIndex)}`);
  }
  return bottomQuote(player, sec, state.config);
}

function payBottomRowCost(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly action: BottomActionId;
    readonly requiredAmount: number;
    readonly paidResourceIds: readonly string[];
    readonly useCoercion: boolean;
    readonly coercionCardId: number | undefined;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const player = getPlayer(state, seatIndex);
  const requiredResourceType = BOTTOM_RESOURCE_COST_TYPE[params.action];
  let next = state;
  let remaining = params.requiredAmount;

  if (params.useCoercion) {
    if (player.faction !== "crimea") {
      throw new Error("Only Crimea may use Coercion");
    }
    if (player.coercionUsedThisTurn) {
      throw new Error("Crimea Coercion may only be used once per turn");
    }
    if (params.coercionCardId === undefined) {
      throw new Error("Must specify coercionCardId when useCoercion is true");
    }
    next = discardCombatCards(
      next,
      seatIndex,
      { cardIds: [params.coercionCardId], reason: "Crimea Coercion" },
      deltas,
    );
    next = replacePlayer(next, {
      ...getPlayer(next, seatIndex),
      coercionUsedThisTurn: true,
    });
    remaining = Math.max(0, remaining - 1);
  }

  return spendControlledResources(
    next,
    seatIndex,
    {
      resourceIds: params.paidResourceIds,
      expectedTotal: remaining,
      requiredType: requiredResourceType,
    },
    deltas,
  );
}

export function executeBottomUpgrade(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<
      ScytheCommand,
      { readonly type: "BOTTOM_UPGRADE" }
    >;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { sectionIndex, command } = params;
  const spec = getBottomCostAndReward(state, seatIndex, sectionIndex);
  if (spec.action !== "upgrade") {
    throw new Error("Selected section bottom action is not Upgrade");
  }
  let next = payBottomRowCost(
    state,
    seatIndex,
    {
      action: "upgrade",
      requiredAmount: spec.cost,
      paidResourceIds: command.paidResourceIds,
      useCoercion: command.useCoercion,
      coercionCardId: command.coercionCardId,
    },
    deltas,
  );
  next = applyUpgradeUnlock(
    next,
    seatIndex,
    {
      ...command,
    },
    deltas,
  );
  next = adjustPlayerStats(
    next,
    seatIndex,
    { coins: spec.coinReward, reason: "Upgrade coin reward" },
    deltas,
  );
  return triggerEnlistNeighbors(next, seatIndex, "upgrade", deltas);
}

export function executeBottomDeploy(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<
      ScytheCommand,
      { readonly type: "BOTTOM_DEPLOY" }
    >;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { sectionIndex, command } = params;
  const spec = getBottomCostAndReward(state, seatIndex, sectionIndex);
  if (spec.action !== "deploy") {
    throw new Error("Selected section bottom action is not Deploy");
  }
  if (!getPlayerWorkerHexIds(state, seatIndex).includes(command.targetHexId)) {
    throw new Error("Deploy target hex must contain one of your Workers");
  }
  let next = payBottomRowCost(
    state,
    seatIndex,
    {
      action: "deploy",
      requiredAmount: spec.cost,
      paidResourceIds: command.paidResourceIds,
      useCoercion: command.useCoercion,
      coercionCardId: command.coercionCardId,
    },
    deltas,
  );
  next = deployMechOnHex(
    next,
    seatIndex,
    { mechIndex: command.mechIndex, hexId: command.targetHexId },
    deltas,
  );
  next = adjustPlayerStats(
    next,
    seatIndex,
    { coins: spec.coinReward, reason: "Deploy coin reward" },
    deltas,
  );
  return triggerEnlistNeighbors(next, seatIndex, "deploy", deltas);
}

export function executeBottomBuild(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<ScytheCommand, { readonly type: "BOTTOM_BUILD" }>;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { sectionIndex, command } = params;
  const spec = getBottomCostAndReward(state, seatIndex, sectionIndex);
  if (spec.action !== "build") {
    throw new Error("Selected section bottom action is not Build");
  }
  if (!getPlayerWorkerHexIds(state, seatIndex).includes(command.targetHexId)) {
    throw new Error("Build target hex must contain one of your Workers");
  }
  let next = payBottomRowCost(
    state,
    seatIndex,
    {
      action: "build",
      requiredAmount: spec.cost,
      paidResourceIds: command.paidResourceIds,
      useCoercion: command.useCoercion,
      coercionCardId: command.coercionCardId,
    },
    deltas,
  );
  next = buildStructureOnHex(
    next,
    seatIndex,
    { kind: command.structureKind, hexId: command.targetHexId },
    deltas,
  );
  next = adjustPlayerStats(
    next,
    seatIndex,
    { coins: spec.coinReward, reason: "Build coin reward" },
    deltas,
  );
  return triggerEnlistNeighbors(next, seatIndex, "build", deltas);
}

export function executeBottomEnlist(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<
      ScytheCommand,
      { readonly type: "BOTTOM_ENLIST" }
    >;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { sectionIndex, command } = params;
  const spec = getBottomCostAndReward(state, seatIndex, sectionIndex);
  if (spec.action !== "enlist") {
    throw new Error("Selected section bottom action is not Enlist");
  }
  let next = payBottomRowCost(
    state,
    seatIndex,
    {
      action: "enlist",
      requiredAmount: spec.cost,
      paidResourceIds: command.paidResourceIds,
      useCoercion: command.useCoercion,
      coercionCardId: command.coercionCardId,
    },
    deltas,
  );
  next = applyEnlistUnlock(
    next,
    seatIndex,
    {
      bottomAction: command.enlistBottomAction,
      recruitBonusKind: command.recruitBonusKind,
    },
    deltas,
  );
  next = adjustPlayerStats(
    next,
    seatIndex,
    { coins: spec.coinReward, reason: "Enlist coin reward" },
    deltas,
  );
  return triggerEnlistNeighbors(next, seatIndex, "enlist", deltas);
}

export function executeBottomFactoryMove(
  state: CanonicalGameState,
  seatIndex: number,
  command: Extract<ScytheCommand, { readonly type: "BOTTOM_FACTORY_MOVE" }>,
  deltas: LedgerDelta[],
) {
  return executeMoveSteps(
    state,
    seatIndex,
    {
      steps: [command],
      maxUnits: 1,
      isFactoryMove: true,
    },
    deltas,
  );
}
export function executeBottomRewards(
  state: CanonicalGameState,
  command: Extract<ScytheCommand, { type: "BOTTOM_REWARDS_ONLY" }>,
  sectionIndex: number,
  deltas: LedgerDelta[],
) {
  const seat = command.seatIndex,
    player = getPlayer(state, seat),
    spec = getBottomCostAndReward(state, seat, sectionIndex);
  if (
    state.config.matRulesVersion === 1 ||
    !allPiecesPlaced(state, player, spec.action)
  )
    throw new Error("The pieces for this bottom action are still available");
  const paid = payBottomRowCost(
    state,
    seat,
    {
      action: spec.action,
      requiredAmount: spec.cost,
      paidResourceIds: command.paidResourceIds,
      useCoercion: command.useCoercion,
      coercionCardId: command.coercionCardId,
    },
    deltas,
  );
  const next = adjustPlayerStats(
    paid,
    seat,
    { coins: spec.coinReward, reason: spec.action + " coin reward" },
    deltas,
  );
  return triggerEnlistNeighbors(next, seat, spec.action, deltas);
}
