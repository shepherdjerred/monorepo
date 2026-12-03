import { executeMoveSteps } from "#engine/actions/move.ts";
import { getHexDef } from "#engine/data/board.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import {
  getPlayerBuiltStructures,
  getPlayerUnits,
  getPlayerWorkerHexIds,
} from "#engine/rules/control.ts";
import { executeProduceOnHexes } from "#engine/rules/effects.ts";
import {
  addResourceToHex,
  spawnWorkersOnHex,
} from "#engine/rules/helpers-board.ts";
import {
  adjustPlayerStats,
  drawCombatCards,
  getPlayer,
} from "#engine/rules/helpers.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

function getTopUpgradeCount(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: number,
): number {
  const player = getPlayer(state, seatIndex);
  return player.upgradesDone.filter(
    (u) => Number(u.split(":")[0]) === sectionIndex,
  ).length;
}

export function executeTopMoveOrGain(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<ScytheCommand, { readonly type: "TOP_MOVE" }>;
  },
  deltas: LedgerDelta[],
): {
  readonly nextState: CanonicalGameState;
  readonly pendingCombats: readonly string[];
  readonly pendingEncounterHex: string | null;
  readonly pendingFactoryClaim: boolean;
} {
  const p = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[p.playerMat].sections[params.sectionIndex];
  if (sec?.top.action !== "move_gain") {
    throw new Error("Selected section does not have Move/Gain top-row action");
  }
  const upgrades = getTopUpgradeCount(state, seatIndex, params.sectionIndex);
  if (params.command.mode === "gain_coin") {
    const coins = upgrades >= 1 ? 2 : 1;
    return {
      nextState: adjustPlayerStats(
        state,
        seatIndex,
        { coins, reason: "Move/Gain" },
        deltas,
      ),
      pendingCombats: [],
      pendingEncounterHex: null,
      pendingFactoryClaim: false,
    };
  }
  const maxUnits = upgrades >= 2 ? 3 : 2;
  return executeMoveSteps(
    state,
    seatIndex,
    { steps: params.command.steps, maxUnits, isFactoryMove: false },
    deltas,
  );
}

export function executeTopBolster(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<ScytheCommand, { readonly type: "TOP_BOLSTER" }>;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[p.playerMat].sections[params.sectionIndex];
  if (sec?.top.action !== "bolster") {
    throw new Error("Selected section does not have Bolster top-row action");
  }
  if (p.coins < 1) throw new Error("Bolster requires $1");
  const upgrades = getTopUpgradeCount(state, seatIndex, params.sectionIndex);
  const hasMonument = getPlayerBuiltStructures(state, seatIndex).some(
    (s) => s.kind === "monument",
  );

  let next = adjustPlayerStats(
    state,
    seatIndex,
    { coins: -1, reason: "Bolster cost" },
    deltas,
  );
  if (params.command.choice === "power") {
    const power = upgrades >= 1 ? 3 : 2;
    next = adjustPlayerStats(
      next,
      seatIndex,
      { power, reason: "Bolster" },
      deltas,
    );
  } else {
    const count = upgrades >= 2 ? 2 : 1;
    next = drawCombatCards(
      next,
      seatIndex,
      { count, reason: "Bolster" },
      deltas,
    );
  }
  if (hasMonument) {
    next = adjustPlayerStats(
      next,
      seatIndex,
      { popularity: 1, reason: "Monument bonus" },
      deltas,
    );
  }
  return next;
}

function applyTradeResourcePlacements(
  state: CanonicalGameState,
  seatIndex: number,
  placements: readonly {
    readonly resourceType: ResourceType;
    readonly hexId: string;
  }[],
  deltas: LedgerDelta[],
): CanonicalGameState {
  if (placements.length !== 2) {
    throw new Error("Trade resources requires 2 resource placements");
  }
  const workerHexes = new Set(getPlayerWorkerHexIds(state, seatIndex));
  if (workerHexes.size === 0) {
    throw new Error("No Worker hexes available to receive Trade resources");
  }
  let next = state;
  for (const item of placements) {
    if (!workerHexes.has(item.hexId)) {
      throw new Error(`Trade hex ${item.hexId} does not have your Worker`);
    }
    next = addResourceToHex(
      next,
      seatIndex,
      { resourceType: item.resourceType, hexId: item.hexId },
      deltas,
    );
  }
  return next;
}

export function executeTopTrade(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<ScytheCommand, { readonly type: "TOP_TRADE" }>;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[p.playerMat].sections[params.sectionIndex];
  if (sec?.top.action !== "trade") {
    throw new Error("Selected section does not have Trade top-row action");
  }
  if (p.coins < 1) throw new Error("Trade requires $1");
  const upgrades = getTopUpgradeCount(state, seatIndex, params.sectionIndex);
  const hasArmory = getPlayerBuiltStructures(state, seatIndex).some(
    (s) => s.kind === "armory",
  );

  let next = adjustPlayerStats(
    state,
    seatIndex,
    { coins: -1, reason: "Trade cost" },
    deltas,
  );
  if (params.command.choice === "popularity") {
    const popularity = upgrades >= 1 ? 2 : 1;
    next = adjustPlayerStats(
      next,
      seatIndex,
      { popularity, reason: "Trade" },
      deltas,
    );
  } else {
    next = applyTradeResourcePlacements(
      next,
      seatIndex,
      params.command.resourcePlacements,
      deltas,
    );
  }
  if (hasArmory) {
    next = adjustPlayerStats(
      next,
      seatIndex,
      { power: 1, reason: "Armory bonus" },
      deltas,
    );
  }
  return next;
}

function applyMillBonus(
  state: CanonicalGameState,
  seatIndex: number,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const mill = getPlayerBuiltStructures(state, seatIndex).find(
    (s) => s.kind === "mill",
  );
  if (mill?.location === null || mill?.location === undefined) return state;

  const millHex = getHexDef(mill.location);
  if (millHex.terrain === "village") {
    const countNow = getPlayerUnits(state, seatIndex, "worker").filter(
      (u) => u.location !== null,
    ).length;
    return countNow < 8
      ? spawnWorkersOnHex(
          state,
          seatIndex,
          { amount: 1, hexId: mill.location },
          deltas,
        )
      : state;
  }
  const resourceMap: Readonly<
    Partial<Record<typeof millHex.terrain, ResourceType>>
  > = { farm: "food", forest: "wood", mountain: "metal", tundra: "oil" };
  const resourceType = resourceMap[millHex.terrain];
  return resourceType === undefined
    ? state
    : addResourceToHex(
        state,
        seatIndex,
        { resourceType, hexId: mill.location },
        deltas,
      );
}

export function executeTopProduce(
  state: CanonicalGameState,
  seatIndex: number,
  params: {
    readonly sectionIndex: number;
    readonly command: Extract<ScytheCommand, { readonly type: "TOP_PRODUCE" }>;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[p.playerMat].sections[params.sectionIndex];
  if (sec?.top.action !== "produce") {
    throw new Error("Selected section does not have Produce top-row action");
  }
  const upgrades = getTopUpgradeCount(state, seatIndex, params.sectionIndex);
  const maxHexes = upgrades >= 2 ? 3 : 2;
  const { hexIds } = params.command;
  if (hexIds.length > maxHexes || new Set(hexIds).size !== hexIds.length) {
    throw new Error(`May produce on at most ${String(maxHexes)} unique hexes`);
  }

  const deployedWorkers = getPlayerUnits(state, seatIndex, "worker").filter(
    (u) => u.location !== null,
  ).length;
  const needPower = deployedWorkers >= 4 ? 1 : 0;
  const needPop = deployedWorkers >= 6 ? 1 : 0;
  const needCoin = deployedWorkers >= 8 ? 1 : 0;
  if (p.power < needPower || p.popularity < needPop || p.coins < needCoin) {
    throw new Error("Insufficient Power/Popularity/Coins for Produce upkeep");
  }

  let next = adjustPlayerStats(
    state,
    seatIndex,
    {
      power: -needPower,
      popularity: -needPop,
      coins: -needCoin,
      reason: "Produce upkeep",
    },
    deltas,
  );
  next = executeProduceOnHexes(next, seatIndex, hexIds, deltas);
  return applyMillBonus(next, seatIndex, deltas);
}
