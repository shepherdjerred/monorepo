import {
  allPiecesPlaced,
  availableUpgradeSources,
  availableUpgradeDestinations,
} from "#engine/rules/mat-upgrades.ts";
import { canUseArtillery } from "#engine/combat/combat.ts";
import { applyCommand } from "#engine/core/apply.ts";
import { FACTORY_HEX_ID, getHexDef } from "#engine/data/board.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { canClaimObjectiveNow } from "#engine/data/objectives.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
} from "#engine/data/player-mats.ts";
import {
  getControlledHexIds,
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
  getPlayerUnits,
  getPlayerWorkerHexIds,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import {
  pickFirstAvailableMech,
  pickFirstEnlistPair,
} from "#engine/rules/effects-targets.ts";
import { getPlayer } from "#engine/rules/helpers.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  AiDifficulty,
  BottomActionId,
  CanonicalGameState,
  HexId,
  MechAbilityId,
  StructureKind,
} from "#engine/types/state.ts";
import {
  planAuctionBid,
  planClaimFactoryCard,
  planCombatCommand,
  planEncounterChoice,
  planSelectCombatHex,
  planTopFactory,
} from "#engine/ai/ai-combat-encounter.ts";
import {
  aiHashNoise,
  countControlledByType,
  getBottomCost,
  getTopUpgradeCount,
  pickCheapestPaidResources,
  planFactoryMove,
  planTopMove,
  planTopProduce,
  planTopTrade,
  scoreStructurePlacement,
} from "#engine/ai/ai-move-planner.ts";

const TERRAIN_TO_RES = {
  farm: "food",
  forest: "wood",
  mountain: "metal",
  tundra: "oil",
} as const;

function isAiPlayer(state: CanonicalGameState, seatIndex: number): boolean {
  const player = state.players[seatIndex];
  return player !== undefined && player.aiDifficulty !== null;
}

function findCombatAiSeat(state: CanonicalGameState): number | null {
  const combat = state.turn.activeCombat;
  if (combat === null) return null;
  if (combat.stage === "pre_combat") {
    if (
      canUseArtillery(state, combat.attackerSeat) &&
      isAiPlayer(state, combat.attackerSeat)
    ) {
      return combat.attackerSeat;
    }
    return canUseArtillery(state, combat.defenderSeat) &&
      isAiPlayer(state, combat.defenderSeat)
      ? combat.defenderSeat
      : null;
  }
  if (combat.attackerBid === null && isAiPlayer(state, combat.attackerSeat))
    return combat.attackerSeat;
  return combat.defenderBid === null && isAiPlayer(state, combat.defenderSeat)
    ? combat.defenderSeat
    : null;
}

export function findActionableAiSeat(state: CanonicalGameState): number | null {
  if (state.phase === "game_over") return null;
  if (state.phase === "auction") {
    const bidder = state.auction?.currentBidderSeat;
    return bidder !== undefined && isAiPlayer(state, bidder) ? bidder : null;
  }
  if (state.turn.activeCombat !== null) return findCombatAiSeat(state);
  if (
    state.turn.overlapPriorSeat !== null &&
    !state.turn.overlapPriorBottomDone &&
    isAiPlayer(state, state.turn.overlapPriorSeat)
  ) {
    return state.turn.overlapPriorSeat;
  }
  return isAiPlayer(state, state.turn.activeSeat)
    ? state.turn.activeSeat
    : null;
}

function getLegalSections(
  state: CanonicalGameState,
  seatIndex: number,
): readonly (0 | 1 | 2 | 3 | "factory")[] {
  const player = getPlayer(state, seatIndex);
  const sections: (0 | 1 | 2 | 3 | "factory")[] = [];
  for (const idx of [0, 1, 2, 3] as const) {
    if (player.faction === "rusviet" || player.lastSectionIndex !== idx)
      sections.push(idx);
  }
  if (
    player.factoryCardId !== null &&
    (player.faction === "rusviet" || player.lastSectionIndex !== -1)
  ) {
    sections.push("factory");
  }
  return sections;
}

function planTopRowForSection(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: 0 | 1 | 2 | 3 | "factory",
  difficulty: AiDifficulty,
): ScytheCommand {
  if (sectionIndex === "factory")
    return (
      planTopFactory(state, seatIndex) ?? { type: "SKIP_TOP_ROW", seatIndex }
    );
  const player = getPlayer(state, seatIndex);
  const sec = PLAYER_MATS[player.playerMat].sections[sectionIndex];
  switch (sec.top.action) {
    case "move_gain":
      return planTopMove(state, seatIndex, sectionIndex, difficulty);
    case "bolster": {
      if (player.coins < 1) return { type: "SKIP_TOP_ROW", seatIndex };
      const wantPower =
        player.power < 12 &&
        (player.combatCardIds.length >= 3 || player.power < 5);
      return {
        type: "TOP_BOLSTER",
        seatIndex,
        choice: wantPower ? "power" : "combat_card",
      };
    }
    case "trade":
      return (
        planTopTrade(state, seatIndex, difficulty) ?? {
          type: "SKIP_TOP_ROW",
          seatIndex,
        }
      );
    case "produce":
      return (
        planTopProduce(state, seatIndex, sectionIndex) ?? {
          type: "SKIP_TOP_ROW",
          seatIndex,
        }
      );
  }
}

function mechAbilityPriority(ability: MechAbilityId | undefined): number {
  if (ability === "speed") return 10;
  return ability === "riverwalk" ? 8 : 6;
}

function pickBestMechIndex(
  state: CanonicalGameState,
  seatIndex: number,
): number | null {
  const abilities = FACTIONS[getPlayer(state, seatIndex).faction].mechAbilities;
  const unplaced = getPlayerUnits(state, seatIndex, "mech").filter(
    (u) => u.location === null && u.mechIndex !== null,
  );
  let bestIdx = unplaced[0]?.mechIndex ?? null;
  let bestScore = -1;
  for (const unit of unplaced) {
    if (unit.mechIndex === null) continue;
    const score = mechAbilityPriority(abilities[unit.mechIndex]);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = unit.mechIndex;
    }
  }
  return bestIdx ?? pickFirstAvailableMech(state, seatIndex, undefined);
}

function pickBestBuildCandidate(
  state: CanonicalGameState,
  seatIndex: number,
): { readonly kind: StructureKind; readonly hexId: HexId } | null {
  const controlled = new Set(getControlledHexIds(state, seatIndex));
  const validHexes = getPlayerWorkerHexIds(state, seatIndex).filter((hexId) => {
    if (!controlled.has(hexId)) return false;
    const hex = getHexDef(hexId);
    return (
      hex.terrain !== "home" &&
      hex.terrain !== "lake" &&
      hex.terrain !== "factory" &&
      getStructureOnHex(state, hexId) === null
    );
  });
  if (validHexes.length === 0) return null;
  const unbuilt = (["mill", "monument", "armory", "mine"] as const).filter(
    (kind) =>
      Object.values(state.structures).some(
        (s) =>
          s.ownerSeat === seatIndex && s.kind === kind && s.location === null,
      ),
  );
  let best: { readonly kind: StructureKind; readonly hexId: HexId } | null =
    null;
  let bestScore = -999;
  for (const kind of unbuilt) {
    for (const hexId of validHexes) {
      const score = scoreStructurePlacement(state, seatIndex, hexId, kind);
      if (score > bestScore) {
        bestScore = score;
        best = { kind, hexId };
      }
    }
  }
  return best;
}

function topUpgradeActionRank(action: string): number {
  if (action === "produce") return 4;
  if (action === "move_gain") return 3;
  return action === "bolster" ? 2 : 1;
}

function pickUpgradeTrackPair(state: CanonicalGameState, seatIndex: number) {
  const player = getPlayer(state, seatIndex);
  if (player.upgradesDone.length >= 6) return null;
  const mat = PLAYER_MATS[player.playerMat];
  const sources = availableUpgradeSources(player, state.config);
  const destinations = availableUpgradeDestinations(player, state.config);
  const top = sources.toSorted(
    (a, b) =>
      topUpgradeActionRank(mat.sections[b.topSectionIndex]?.top.action ?? "") -
      topUpgradeActionRank(mat.sections[a.topSectionIndex]?.top.action ?? ""),
  )[0];
  const bottom = destinations.toSorted(
    (a, b) =>
      (mat.sections[b.bottomSectionIndex]?.bottom.baseCost ?? 0) -
      (mat.sections[a.bottomSectionIndex]?.bottom.baseCost ?? 0),
  )[0];
  return top && bottom ? { ...top, ...bottom } : null;
}

function resolveBottomPayment(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly action: BottomActionId;
  readonly requiredAmount: number;
  readonly difficulty: AiDifficulty;
}): {
  readonly paidResourceIds: readonly string[];
  readonly useCoercion: boolean;
  readonly coercionCardId?: number;
} | null {
  const { state, seatIndex, action, requiredAmount, difficulty } = params;
  const player = getPlayer(state, seatIndex);
  const resType = BOTTOM_RESOURCE_COST_TYPE[action];
  const availableCount = countControlledByType(state, seatIndex)[resType];
  if (availableCount >= requiredAmount) {
    return {
      paidResourceIds: pickCheapestPaidResources(
        state,
        seatIndex,
        requiredAmount,
        resType,
      ),
      useCoercion: false,
    };
  }
  const canCoerce =
    player.faction === "crimea" &&
    !player.coercionUsedThisTurn &&
    player.combatCardIds.length > 0 &&
    availableCount + 1 >= requiredAmount &&
    (difficulty === "medium" || player.combatCardIds.length >= 2);
  if (!canCoerce) return null;
  const lowestCard = [...player.combatCardIds].toSorted(
    (a, b) => getCombatCardPower(a) - getCombatCardPower(b),
  )[0];
  if (lowestCard === undefined) return null;
  return {
    paidResourceIds: pickCheapestPaidResources(
      state,
      seatIndex,
      Math.max(0, requiredAmount - 1),
      resType,
    ),
    useCoercion: true,
    coercionCardId: lowestCard,
  };
}

function planBottomRowForSection(
  state: CanonicalGameState,
  seatIndex: number,
  sectionIndex: 0 | 1 | 2 | 3,
  difficulty: AiDifficulty,
): ScytheCommand | null {
  const info = getBottomCost(state, seatIndex, sectionIndex);
  const payment = resolveBottomPayment({
    state,
    seatIndex,
    action: info.action,
    requiredAmount: info.cost,
    difficulty,
  });
  if (payment === null) return null;
  const coercion =
    payment.useCoercion && payment.coercionCardId !== undefined
      ? { useCoercion: true, coercionCardId: payment.coercionCardId }
      : { useCoercion: false };

  if (
    state.config.matRulesVersion !== 1 &&
    allPiecesPlaced(state, getPlayer(state, seatIndex), info.action)
  )
    return {
      type: "BOTTOM_REWARDS_ONLY",
      seatIndex,
      paidResourceIds: [...payment.paidResourceIds],
      ...coercion,
    };
  if (info.action === "upgrade") {
    const pair = pickUpgradeTrackPair(state, seatIndex);
    return pair === null
      ? null
      : {
          type: "BOTTOM_UPGRADE",
          seatIndex,
          paidResourceIds: [...payment.paidResourceIds],
          ...coercion,
          ...pair,
        };
  }
  if (info.action === "deploy") {
    const mechIndex = pickBestMechIndex(state, seatIndex);
    const targetHexId = getPlayerWorkerHexIds(state, seatIndex)[0];
    return mechIndex === null || targetHexId === undefined
      ? null
      : {
          type: "BOTTOM_DEPLOY",
          seatIndex,
          paidResourceIds: [...payment.paidResourceIds],
          ...coercion,
          mechIndex,
          targetHexId,
        };
  }
  if (info.action === "build") {
    const cand = pickBestBuildCandidate(state, seatIndex);
    return cand === null
      ? null
      : {
          type: "BOTTOM_BUILD",
          seatIndex,
          paidResourceIds: [...payment.paidResourceIds],
          ...coercion,
          structureKind: cand.kind,
          targetHexId: cand.hexId,
        };
  }
  const pair = pickFirstEnlistPair(state, seatIndex, undefined);
  return pair === null
    ? null
    : {
        type: "BOTTOM_ENLIST",
        seatIndex,
        paidResourceIds: [...payment.paidResourceIds],
        ...coercion,
        enlistBottomAction: pair.bottomAction,
        recruitBonusKind: pair.recruitBonus,
      };
}

function scoreBottomActionValue(
  state: CanonicalGameState,
  seatIndex: number,
  action: BottomActionId,
  coinReward: number,
): number {
  const player = getPlayer(state, seatIndex);
  let score = 16 + coinReward * (player.coins <= 2 ? 2.5 : 1.5);
  const completingStar =
    (action === "upgrade" &&
      player.upgradesDone.length === 5 &&
      !player.stars.includes("upgrades")) ||
    (action === "deploy" &&
      getPlayerDeployedUnits(state, seatIndex, "mech").length === 3 &&
      !player.stars.includes("mechs")) ||
    (action === "build" &&
      getPlayerBuiltStructures(state, seatIndex).length === 3 &&
      !player.stars.includes("structures")) ||
    (action === "enlist" &&
      player.enlistedBonuses.length === 3 &&
      !player.stars.includes("recruits"));
  if (completingStar) score += 18;
  return player.enlistedBonuses.includes(action) ? score + 3 : score;
}

function scoreProducePreview(
  state: CanonicalGameState,
  seatIndex: number,
  section: number,
  params: {
    readonly hexIds: readonly string[];
    readonly bottomExecutable: boolean;
  },
): number {
  const owned = countControlledByType(state, seatIndex);
  let usefulYield = 0;
  for (const hexId of params.hexIds) {
    const count = getUnitsOnHex(state, hexId).filter(
      (u) => u.ownerSeat === seatIndex && u.kind === "worker",
    ).length;
    const terrain = getHexDef(hexId).terrain;
    const rType =
      terrain === "farm" ||
      terrain === "forest" ||
      terrain === "mountain" ||
      terrain === "tundra"
        ? TERRAIN_TO_RES[terrain]
        : undefined;
    if (rType === undefined || owned[rType] < 6) usefulYield += count;
  }
  return usefulYield === 0 && !params.bottomExecutable
    ? 2
    : 8 + usefulYield * 3 + getTopUpgradeCount(state, seatIndex, section) * 2;
}

function scoreTradePreview(
  state: CanonicalGameState,
  seatIndex: number,
  topCmd: Extract<ScytheCommand, { readonly type: "TOP_TRADE" }>,
  bottomExecutable: boolean,
): number {
  const player = getPlayer(state, seatIndex);
  const workers = getPlayerDeployedUnits(state, seatIndex, "worker").length;
  if (workers >= 6 && player.popularity === 0 && topCmd.choice === "popularity")
    return 22;
  if (topCmd.choice === "resources") {
    if (bottomExecutable) return 16;
    const owned = countControlledByType(state, seatIndex);
    return topCmd.resourcePlacements.some((p) => owned[p.resourceType] < 3)
      ? 14
      : 3;
  }
  if (!bottomExecutable && player.coins <= 1) return 2;
  return player.popularity < 7 ? 9 : player.popularity >= 15 ? 14 : 6;
}

function scoreMovePreview(
  state: CanonicalGameState,
  seatIndex: number,
  topCmd: Extract<ScytheCommand, { readonly type: "TOP_MOVE" }>,
): number {
  const player = getPlayer(state, seatIndex);
  if (topCmd.mode === "gain_coin")
    return player.coins === 0 ? 24 : player.coins <= 2 ? 12 : 4;
  const charId = getPlayerUnits(state, seatIndex, "character")[0]?.id;
  const hitsGoal = topCmd.steps.some(
    (s) =>
      s.unitId === charId &&
      (state.encounterTokens.includes(s.toHexId) ||
        (s.toHexId === FACTORY_HEX_ID && player.factoryCardId === null)),
  );
  if (hitsGoal) return 22;
  const combat = topCmd.steps.some((s) =>
    getUnitsOnHex(state, s.toHexId).some(
      (u) => u.ownerSeat !== seatIndex && u.kind !== "worker",
    ),
  );
  return combat ? 24 : 5 + topCmd.steps.length * 2;
}

function scoreBolsterPreview(
  state: CanonicalGameState,
  seatIndex: number,
  bottomExecutable: boolean,
): number {
  const player = getPlayer(state, seatIndex);
  if (
    getPlayerDeployedUnits(state, seatIndex, "worker").length >= 4 &&
    player.power === 0
  )
    return 22;
  const push =
    !player.stars.includes("power") &&
    (player.power >= 12 || (player.stars.length >= 3 && player.coins >= 4))
      ? 18
      : 0;
  return !bottomExecutable && push === 0 && player.coins <= 1 ? 2 : 7 + push;
}

function scoreTopActionPreview(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly section: 0 | 1 | 2 | 3 | "factory";
  readonly topCmd: ScytheCommand;
  readonly bottomExecutable: boolean;
}): number {
  const { state, seatIndex, section, topCmd, bottomExecutable } = params;
  if (section === "factory") return 2;
  const player = getPlayer(state, seatIndex);
  const topAction = PLAYER_MATS[player.playerMat].sections[section].top.action;
  if (topAction === "produce" && topCmd.type === "TOP_PRODUCE") {
    return scoreProducePreview(state, seatIndex, section, {
      hexIds: topCmd.hexIds,
      bottomExecutable,
    });
  }
  if (topAction === "trade" && topCmd.type === "TOP_TRADE")
    return scoreTradePreview(state, seatIndex, topCmd, bottomExecutable);
  if (topAction === "bolster")
    return scoreBolsterPreview(state, seatIndex, bottomExecutable);
  return topAction === "move_gain" && topCmd.type === "TOP_MOVE"
    ? scoreMovePreview(state, seatIndex, topCmd)
    : 0;
}

function simulateTopAndScoreMedium(params: {
  readonly afterChoose: CanonicalGameState;
  readonly seatIndex: number;
  readonly section: 0 | 1 | 2 | 3;
  readonly topCmd: ScytheCommand;
  readonly difficulty: AiDifficulty;
}): { readonly bottomExecutable: boolean; readonly bonus: number } {
  try {
    const afterTop = applyCommand(params.afterChoose, params.topCmd).nextState;
    const canBottom =
      afterTop.phase === "playing" &&
      afterTop.turn.activeSeat === params.seatIndex &&
      afterTop.turn.activeCombat === null &&
      afterTop.turn.pendingCombats.length === 0 &&
      afterTop.turn.pendingEncounter === null &&
      !afterTop.turn.pendingFactoryClaim;
    const bottomCmd = canBottom
      ? planBottomRowForSection(
          afterTop,
          params.seatIndex,
          params.section,
          params.difficulty,
        )
      : null;
    let bonus = 0;
    if (bottomCmd !== null) {
      const info = getBottomCost(afterTop, params.seatIndex, params.section);
      bonus +=
        scoreBottomActionValue(
          afterTop,
          params.seatIndex,
          info.action,
          info.coinReward,
        ) + 8;
    }
    if (afterTop.turn.pendingEncounter !== null) bonus += 14;
    if (afterTop.turn.pendingFactoryClaim) bonus += 16;
    if (afterTop.turn.pendingCombats.length > 0) bonus += 8;
    return { bottomExecutable: bottomCmd !== null, bonus };
  } catch {
    return { bottomExecutable: false, bonus: -10 };
  }
}

function scoreSectionChoice(
  state: CanonicalGameState,
  seatIndex: number,
  section: 0 | 1 | 2 | 3 | "factory",
  difficulty: AiDifficulty,
): number {
  let afterChoose: CanonicalGameState;
  try {
    afterChoose = applyCommand(state, {
      type: "CHOOSE_SECTION",
      seatIndex,
      sectionIndex: section,
    }).nextState;
  } catch {
    return -999;
  }
  const topCmd = planTopRowForSection(
    afterChoose,
    seatIndex,
    section,
    difficulty,
  );
  if (topCmd.type === "SKIP_TOP_ROW") {
    if (section === "factory") return -20;
    if (
      planBottomRowForSection(afterChoose, seatIndex, section, difficulty) ===
      null
    )
      return -15;
    const info = getBottomCost(state, seatIndex, section);
    return (
      scoreBottomActionValue(state, seatIndex, info.action, info.coinReward) - 2
    );
  }
  const medSim =
    section === "factory"
      ? { bottomExecutable: false, bonus: 0 }
      : simulateTopAndScoreMedium({
          afterChoose,
          seatIndex,
          section,
          topCmd,
          difficulty,
        });
  let score = scoreTopActionPreview({
    state,
    seatIndex,
    section,
    topCmd,
    bottomExecutable: medSim.bottomExecutable,
  });
  if (difficulty === "medium") {
    return score + medSim.bonus;
  }
  if (
    section !== "factory" &&
    planBottomRowForSection(afterChoose, seatIndex, section, difficulty) !==
      null
  ) {
    const info = getBottomCost(afterChoose, seatIndex, section);
    score +=
      scoreBottomActionValue(
        afterChoose,
        seatIndex,
        info.action,
        info.coinReward,
      ) + 4;
  }
  return (
    score *
    (1 +
      0.35 *
        aiHashNoise(
          state.seed,
          state.seq,
          seatIndex,
          section === "factory" ? 9 : section,
        ))
  );
}

function validateOrFallback(
  state: CanonicalGameState,
  seatIndex: number,
  candidate: ScytheCommand,
): ScytheCommand {
  try {
    applyCommand(state, candidate);
    return candidate;
  } catch {
    const fallbacks: ScytheCommand[] = [
      { type: "END_TURN", seatIndex },
      { type: "SKIP_TOP_ROW", seatIndex },
      { type: "SUBMIT_COMBAT_BID", seatIndex, powerDial: 0, combatCardIds: [] },
      { type: "DECIDE_ARTILLERY", seatIndex, useArtillery: false },
      ...getLegalSections(state, seatIndex).map((sec): ScytheCommand => ({
        type: "CHOOSE_SECTION",
        seatIndex,
        sectionIndex: sec,
      })),
      { type: "FINISH_ENCOUNTER", seatIndex },
      ...([0, 1, 2] as const).map((optionIndex): ScytheCommand => ({
        type: "RESOLVE_ENCOUNTER",
        seatIndex,
        optionIndex,
        paidResourceIds: [],
        paidCombatCardIds: [],
        finishPolaniaEncounter: true,
      })),
    ];
    if (state.turn.pendingCombats[0] !== undefined)
      fallbacks.push({
        type: "SELECT_COMBAT_HEX",
        seatIndex,
        hexId: state.turn.pendingCombats[0],
      });
    if (state.factoryPool[0] !== undefined)
      fallbacks.push({
        type: "CLAIM_FACTORY_CARD",
        seatIndex,
        factoryCardId: state.factoryPool[0],
      });
    for (const fb of fallbacks) {
      try {
        applyCommand(state, fb);
        return fb;
      } catch {
        // Try next legal fallback
      }
    }
    return candidate;
  }
}

function pickInterruptOrOverlapCommand(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand | null {
  if (state.phase === "auction")
    return planAuctionBid(state, seatIndex, difficulty);
  if (state.turn.activeCombat !== null)
    return planCombatCommand(state, seatIndex, difficulty);
  if (state.turn.pendingCombats.length > 0)
    return planSelectCombatHex(state, seatIndex);
  if (state.turn.pendingEncounter !== null)
    return planEncounterChoice(state, seatIndex, difficulty);
  if (state.turn.pendingFactoryClaim)
    return planClaimFactoryCard(state, seatIndex, difficulty);
  if (
    state.turn.overlapPriorSeat === seatIndex &&
    !state.turn.overlapPriorBottomDone
  ) {
    const sec = state.turn.overlapPriorSectionIndex;
    return sec === 0 || sec === 1 || sec === 2 || sec === 3
      ? (planBottomRowForSection(state, seatIndex, sec, difficulty) ?? {
          type: "END_TURN",
          seatIndex,
        })
      : { type: "END_TURN", seatIndex };
  }
  return null;
}

function pickBestSection(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): 0 | 1 | 2 | 3 | "factory" {
  const sections = getLegalSections(state, seatIndex);
  let bestSec = sections[0] ?? 0;
  let bestScore = -999;
  for (const sec of sections) {
    const s = scoreSectionChoice(state, seatIndex, sec, difficulty);
    if (s > bestScore) {
      bestScore = s;
      bestSec = sec;
    }
  }
  return bestSec;
}

function planMainTurnCommand(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand {
  const selected = state.turn.selectedSectionIndex;
  if (selected === null)
    return {
      type: "CHOOSE_SECTION",
      seatIndex,
      sectionIndex: pickBestSection(state, seatIndex, difficulty),
    };
  if (!state.turn.topRowCompleted) {
    const topSec =
      selected === "factory" ||
      selected === 0 ||
      selected === 1 ||
      selected === 2 ||
      selected === 3
        ? selected
        : 0;
    return planTopRowForSection(state, seatIndex, topSec, difficulty);
  }
  if (!state.turn.bottomRowCompleted) {
    if (selected === "factory") return planFactoryMove(state, seatIndex);
    if (selected === 0 || selected === 1 || selected === 2 || selected === 3) {
      return (
        planBottomRowForSection(state, seatIndex, selected, difficulty) ?? {
          type: "END_TURN",
          seatIndex,
        }
      );
    }
  }
  return { type: "END_TURN", seatIndex };
}

export function chooseNextAiCommand(
  state: CanonicalGameState,
  seatIndex: number,
): ScytheCommand {
  const player = getPlayer(state, seatIndex);
  const difficulty: AiDifficulty = player.aiDifficulty ?? "easy";
  const interrupt = pickInterruptOrOverlapCommand(state, seatIndex, difficulty);
  if (interrupt !== null)
    return validateOrFallback(state, seatIndex, interrupt);
  const claimableObj = player.secretObjectiveIds.find((id) =>
    canClaimObjectiveNow(state, seatIndex, id),
  );
  const cmd: ScytheCommand =
    claimableObj === undefined
      ? planMainTurnCommand(state, seatIndex, difficulty)
      : { type: "CLAIM_OBJECTIVE", seatIndex, objectiveId: claimableObj };
  return validateOrFallback(state, seatIndex, cmd);
}
