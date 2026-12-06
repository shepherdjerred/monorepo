import { topSocketOpen } from "#engine/rules/mat-upgrades.ts";
import { executeMoveSteps } from "#engine/actions/move.ts";
import {
  productionMill,
  quoteProduction,
  TERRAIN_OUTPUT,
} from "#engine/rules/production.ts";
import { getHexDef } from "#engine/data/board.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import {
  getPlayerBuiltStructures,
  getPlayerWorkerHexIds,
} from "#engine/rules/control.ts";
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
  if (params.command.mode === "gain_coin") {
    const coins = topSocketOpen(p, sec, "coin", state.config) ? 2 : 1;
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
  const maxUnits = topSocketOpen(p, sec, "move", state.config) ? 3 : 2;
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
    const power = topSocketOpen(p, sec, "power", state.config) ? 3 : 2;
    next = adjustPlayerStats(
      next,
      seatIndex,
      { power, reason: "Bolster" },
      deltas,
    );
  } else {
    const count = topSocketOpen(p, sec, "card", state.config) ? 2 : 1;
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
  if (
    state.config.matRulesVersion !== 1 &&
    new Set(placements.map((item) => item.hexId)).size !== 1
  )
    throw new Error("Trade places both resources on one worker territory");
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
    const popularity = topSocketOpen(p, sec, "trade", state.config) ? 2 : 1;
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
  const maxHexes = topSocketOpen(p, sec, "produce", state.config) ? 3 : 2;
  const { hexIds } = params.command;
  const legacy = state.config.matRulesVersion === 1;
  const mill = legacy ? null : productionMill(state, seatIndex);
  const regular = hexIds.filter((id) => id !== mill);
  if (regular.length > maxHexes || new Set(hexIds).size !== hexIds.length) {
    throw new Error(`May produce on at most ${String(maxHexes)} unique hexes`);
  }

  const workerHexes = new Set(getPlayerWorkerHexIds(state, seatIndex));
  for (const hexId of regular) {
    if (!legacy && TERRAIN_OUTPUT[getHexDef(hexId).terrain] === undefined)
      throw new Error("Choose a productive territory");
    if (!workerHexes.has(hexId))
      throw new Error(`No workers on ${hexId} to produce`);
  }
  const {
    cost: { power: needPower, popularity: needPop, coins: needCoin },
    output,
  } = quoteProduction(state, seatIndex, hexIds, params.command.useMill);
  if (p.power < needPower || p.popularity < needPop || p.coins < needCoin) {
    throw new Error("Insufficient Power/Popularity/Coins for Produce upkeep");
  }

  const next = adjustPlayerStats(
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
  return applyProductionOutput(next, seatIndex, output, deltas);
}

function applyProductionOutput(
  state: CanonicalGameState,
  seatIndex: number,
  output: ReturnType<typeof quoteProduction>["output"],
  deltas: LedgerDelta[],
): CanonicalGameState {
  let next = state;
  for (const site of output) {
    if (site.amount === 0) continue;
    if (site.kind === "worker") {
      next = spawnWorkersOnHex(
        next,
        seatIndex,
        { amount: site.amount, hexId: site.hexId },
        deltas,
      );
    } else {
      for (let i = 0; i < site.amount; i++)
        next = addResourceToHex(
          next,
          seatIndex,
          { resourceType: site.kind, hexId: site.hexId },
          deltas,
        );
    }
  }
  return next;
}
