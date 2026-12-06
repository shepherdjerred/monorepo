import { getHexDef } from "#engine/data/board.ts";
import {
  getControlledHexIds,
  getPlayerUnits,
  getPlayerWorkerHexIds,
  getStructureOnHex,
} from "#engine/rules/control.ts";
import {
  pickFirstAvailableMech,
  pickFirstAvailableStructure,
  pickFirstEnlistPair,
  pickFirstUpgradePair,
  resolvePlacementHex,
} from "#engine/rules/effects-targets.ts";
import {
  addResourceToHex,
  applyEnlistUnlock,
  applyUpgradeUnlock,
  buildStructureOnHex,
  deployMechOnHex,
  spawnWorkersOnHex,
  spendControlledResources,
} from "#engine/rules/helpers-board.ts";
import {
  adjustPlayerStats,
  discardCombatCards,
  drawCombatCards,
  getPlayer,
} from "#engine/rules/helpers.ts";
import type { EffectChoiceInput } from "#engine/types/commands.ts";
import type { CostExpr, EffectExpr } from "#engine/types/effects.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { CanonicalGameState, HexId } from "#engine/types/state.ts";

export function canAffordCost(
  state: CanonicalGameState,
  seatIndex: number,
  cost: CostExpr,
): boolean {
  const player = getPlayer(state, seatIndex);
  switch (cost.kind) {
    case "free":
      return true;
    case "coin":
      return player.coins >= cost.amount;
    case "power":
      return player.power >= cost.amount;
    case "popularity":
      return player.popularity >= cost.amount;
    case "combatCard":
      return player.combatCardIds.length >= cost.amount;
    case "resource": {
      const controlled = new Set(getControlledHexIds(state, seatIndex));
      const matching = Object.values(state.resources).filter(
        (r) =>
          controlled.has(r.hexId) &&
          (cost.resourceType === "any" || r.type === cost.resourceType),
      );
      return matching.length >= cost.amount;
    }
    case "all":
      return cost.costs.every((c) => canAffordCost(state, seatIndex, c));
  }
}

export function payCostExpr(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly cost: CostExpr;
    readonly paidResourceIds: readonly string[];
    readonly paidCombatCardIds: readonly number[];
    readonly reason: string;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { cost, paidResourceIds, paidCombatCardIds, reason } = params;
  switch (cost.kind) {
    case "free":
      return state;
    case "coin": {
      if (getPlayer(state, seatIndex).coins < cost.amount) {
        throw new Error("Insufficient coins");
      }
      return adjustPlayerStats(
        state,
        seatIndex,
        { coins: -cost.amount, reason },
        deltas,
      );
    }
    case "power": {
      if (getPlayer(state, seatIndex).power < cost.amount) {
        throw new Error("Insufficient power");
      }
      return adjustPlayerStats(
        state,
        seatIndex,
        { power: -cost.amount, reason },
        deltas,
      );
    }
    case "popularity": {
      if (getPlayer(state, seatIndex).popularity < cost.amount) {
        throw new Error("Insufficient popularity");
      }
      return adjustPlayerStats(
        state,
        seatIndex,
        { popularity: -cost.amount, reason },
        deltas,
      );
    }
    case "combatCard": {
      if (paidCombatCardIds.length !== cost.amount) {
        throw new Error(
          `Expected ${String(cost.amount)} combat card(s), got ${String(paidCombatCardIds.length)}`,
        );
      }
      return discardCombatCards(
        state,
        seatIndex,
        { cardIds: paidCombatCardIds, reason },
        deltas,
      );
    }
    case "resource":
      return spendControlledResources(
        state,
        seatIndex,
        {
          resourceIds: paidResourceIds,
          expectedTotal: cost.amount,
          requiredType: cost.resourceType,
        },
        deltas,
      );
    case "all": {
      let next = state;
      for (const sub of cost.costs) {
        next = payCostExpr(
          next,
          seatIndex,
          { cost: sub, paidResourceIds, paidCombatCardIds, reason },
          deltas,
        );
      }
      return next;
    }
  }
}

function produceHexYield(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly hexId: HexId; readonly workerCount: number },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const hex = getHexDef(params.hexId);
  if (hex.terrain === "village") {
    const deployedWorkers = getPlayerUnits(state, seatIndex, "worker").filter(
      (u) => u.location !== null,
    ).length;
    const cap = Math.max(0, 8 - deployedWorkers);
    return spawnWorkersOnHex(
      state,
      seatIndex,
      { amount: Math.min(params.workerCount, cap), hexId: params.hexId },
      deltas,
    );
  }
  const resourceMap: Readonly<
    Partial<Record<typeof hex.terrain, "food" | "wood" | "metal" | "oil">>
  > = {
    farm: "food",
    forest: "wood",
    mountain: "metal",
    tundra: "oil",
  };
  const resourceType = resourceMap[hex.terrain];
  if (resourceType === undefined) return state;

  let next = state;
  for (let i = 0; i < params.workerCount; i++) {
    next = addResourceToHex(
      next,
      seatIndex,
      { resourceType, hexId: params.hexId },
      deltas,
    );
  }
  return next;
}

export function executeProduceOnHexes(
  state: CanonicalGameState,
  seatIndex: number,
  hexIds: readonly HexId[],
  deltas: LedgerDelta[],
): CanonicalGameState {
  let next = state;
  const workerHexes = new Set(getPlayerWorkerHexIds(next, seatIndex));
  for (const hexId of hexIds) {
    if (!workerHexes.has(hexId)) {
      throw new Error(`No workers on ${hexId} to produce`);
    }
    const workerCount = Object.values(next.units).filter(
      (u) =>
        u.ownerSeat === seatIndex &&
        u.kind === "worker" &&
        u.location === hexId,
    ).length;
    next = produceHexYield(next, seatIndex, { hexId, workerCount }, deltas);
  }
  return next;
}

function executeGainResourceEffect(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly effect: Extract<EffectExpr, { readonly kind: "gainResource" }>;
    readonly choices: EffectChoiceInput | undefined;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { effect, choices } = params;
  const defaultHex = resolvePlacementHex(
    state,
    seatIndex,
    effect.placement,
    choices?.chosenHexIds[0],
  );
  let next = state;
  for (let i = 0; i < effect.amount; i++) {
    const resType =
      effect.resourceType === "any"
        ? (choices?.chosenResourceTypes[i] ??
          choices?.chosenResourceTypes[0] ??
          "food")
        : effect.resourceType;
    const targetHex = choices?.chosenHexIds[i] ?? defaultHex;
    next = addResourceToHex(
      next,
      seatIndex,
      { resourceType: resType, hexId: targetHex },
      deltas,
    );
  }
  return next;
}

function executeBoardUnitEffect(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly effect: Extract<
      EffectExpr,
      { readonly kind: "gainWorker" | "deployMech" | "buildStructure" }
    >;
    readonly choices: EffectChoiceInput | undefined;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { effect, choices } = params;
  const hexId = resolvePlacementHex(
    state,
    seatIndex,
    effect.placement,
    choices?.chosenHexIds[0],
  );
  if (effect.kind === "gainWorker") {
    return spawnWorkersOnHex(
      state,
      seatIndex,
      { amount: effect.amount, hexId },
      deltas,
    );
  }
  if (effect.kind === "deployMech") {
    const mechIndex = pickFirstAvailableMech(
      state,
      seatIndex,
      choices?.chosenMechIndex,
    );
    return mechIndex === null
      ? state
      : deployMechOnHex(state, seatIndex, { mechIndex, hexId }, deltas);
  }
  const kind = pickFirstAvailableStructure(
    state,
    seatIndex,
    choices?.chosenStructure,
  );
  if (kind === null) return state;
  if (getStructureOnHex(state, hexId) !== null) {
    throw new Error(`Hex ${hexId} already has a structure`);
  }
  return buildStructureOnHex(state, seatIndex, { kind, hexId }, deltas);
}

export function executeEffectExpr(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly effect: EffectExpr;
    readonly choices: EffectChoiceInput | undefined;
    readonly reason: string;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const { effect, choices, reason } = params;
  switch (effect.kind) {
    case "gainCoin":
      return adjustPlayerStats(
        state,
        seatIndex,
        { coins: effect.amount, reason },
        deltas,
      );
    case "gainPower":
      return adjustPlayerStats(
        state,
        seatIndex,
        { power: effect.amount, reason },
        deltas,
      );
    case "gainPopularity":
      return adjustPlayerStats(
        state,
        seatIndex,
        { popularity: effect.amount, reason },
        deltas,
      );
    case "drawCombatCard":
      return drawCombatCards(
        state,
        seatIndex,
        { count: effect.amount, reason },
        deltas,
      );
    case "gainResource":
      return executeGainResourceEffect(
        state,
        seatIndex,
        { effect, choices },
        deltas,
      );
    case "gainWorker":
    case "deployMech":
    case "buildStructure":
      return executeBoardUnitEffect(
        state,
        seatIndex,
        { effect, choices },
        deltas,
      );
    case "upgrade": {
      const pair = pickFirstUpgradePair(
        state,
        seatIndex,
        choices?.chosenUpgradeTrack,
      );
      return pair === null
        ? state
        : applyUpgradeUnlock(state, seatIndex, pair, deltas);
    }
    case "enlistRecruit": {
      const pair = pickFirstEnlistPair(state, seatIndex, choices);
      return pair === null
        ? state
        : applyEnlistUnlock(
            state,
            seatIndex,
            {
              bottomAction: pair.bottomAction,
              recruitBonusKind: pair.recruitBonus,
            },
            deltas,
          );
    }
    case "produceHexes":
      return executeProduceOnHexes(
        state,
        seatIndex,
        (choices?.produceHexIds ?? []).slice(0, effect.maxHexes),
        deltas,
      );
    case "sequence": {
      let next = state;
      for (const sub of effect.effects) {
        next = executeEffectExpr(
          next,
          seatIndex,
          { effect: sub, choices, reason },
          deltas,
        );
      }
      return next;
    }
  }
}
