import { canUseArtillery } from "#engine/combat/combat.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { getEncounterCard } from "#engine/data/encounters.ts";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import {
  getPlayerWorkerHexIds,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import { canAffordCost } from "#engine/rules/effects.ts";
import {
  pickFirstAvailableMech,
  pickFirstAvailableStructure,
  pickFirstEnlistPair,
  pickFirstUpgradePair,
} from "#engine/rules/effects-targets.ts";
import { getPlayer } from "#engine/rules/helpers.ts";
import type {
  EffectChoiceInput,
  ScytheCommand,
} from "#engine/types/commands.ts";
import type {
  CostExpr,
  EffectExpr,
  ResourceType,
} from "#engine/types/effects.ts";
import type {
  AiDifficulty,
  AuctionSlot,
  CanonicalGameState,
  FactionId,
  HexId,
  PlayerMatId,
} from "#engine/types/state.ts";
import {
  aiHashNoise,
  getNeededResourceDemand,
  pickBestControlledStructureHex,
  pickCheapestPaidResources,
  pickValidBoardPlacementHex,
} from "#engine/ai/ai-move-planner.ts";

const FACTION_SCORE: Readonly<Record<FactionId, number>> = {
  rusviet: 8,
  crimea: 8,
  polania: 6,
  saxony: 5,
  nordic: 5,
};
const MAT_SCORE: Readonly<Record<PlayerMatId, number>> = {
  engineering: 7,
  industrial: 7,
  mechanical: 7,
  patriotic: 5,
  agricultural: 4,
};

function scoreAuctionSlot(
  state: CanonicalGameState,
  seatIndex: number,
  slot: AuctionSlot,
  difficulty: AiDifficulty,
): number {
  const minBid = slot.currentBid === null ? 0 : slot.currentBid + 1;
  const baseValue = FACTION_SCORE[slot.faction] + MAT_SCORE[slot.playerMat];
  const cap = difficulty === "medium" ? Math.max(0, baseValue - 6) : 3;
  let score = baseValue - minBid * 1.4;
  if (minBid > cap) score -= 20;
  if (slot.holderSeat === null) score += 4;
  if (difficulty === "easy")
    score += aiHashNoise(state.seed, state.seq, seatIndex, slot.comboIndex) * 4;
  return score;
}

export function planAuctionBid(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand {
  const auction = state.auction;
  if (auction === null) throw new Error("No active auction");
  const sorted = auction.slots
    .filter((s) => s.holderSeat !== seatIndex)
    .toSorted(
      (a, b) =>
        scoreAuctionSlot(state, seatIndex, b, difficulty) -
        scoreAuctionSlot(state, seatIndex, a, difficulty),
    );
  const chosen = sorted[0] ?? auction.slots[0];
  if (chosen === undefined) throw new Error("Auction has no slots");
  const bidAmount = chosen.currentBid === null ? 0 : chosen.currentBid + 1;
  return {
    type: "PLACE_AUCTION_BID",
    seatIndex,
    comboIndex: chosen.comboIndex,
    bidAmount: Math.min(200, bidAmount),
  };
}

export function planSelectCombatHex(
  state: CanonicalGameState,
  seatIndex: number,
): ScytheCommand {
  let bestHex = state.turn.pendingCombats[0] ?? "";
  let bestScore = -999;
  for (const hexId of state.turn.pendingCombats) {
    const units = getUnitsOnHex(state, hexId);
    const myUnits = units.filter(
      (u) => u.ownerSeat === seatIndex && u.kind !== "worker",
    ).length;
    const oppUnits = units.filter(
      (u) => u.ownerSeat !== seatIndex && u.kind !== "worker",
    ).length;
    const score = myUnits * 3 - oppUnits * 2;
    if (score > bestScore) {
      bestScore = score;
      bestHex = hexId;
    }
  }
  return { type: "SELECT_COMBAT_HEX", seatIndex, hexId: bestHex };
}

function chooseCombatCardsUpTo(
  sortedCardIds: readonly number[],
  maxCards: number,
  targetExtraPower: number,
): number[] {
  if (maxCards <= 0 || sortedCardIds.length === 0 || targetExtraPower <= 0) {
    return [];
  }
  const chosen: number[] = [];
  let sum = 0;
  for (const id of sortedCardIds) {
    if (chosen.length >= maxCards) break;
    chosen.push(id);
    sum += getCombatCardPower(id);
    if (sum >= targetExtraPower) break;
  }
  return chosen;
}

function computeMediumCombatBid(params: {
  readonly state: CanonicalGameState;
  readonly seatIndex: number;
  readonly oppSeat: number;
  readonly isAttacker: boolean;
  readonly maxPower: number;
  readonly maxCards: number;
  readonly oppUnitCount: number;
  readonly cardsAsc: readonly number[];
}): { readonly powerDial: number; readonly combatCardIds: number[] } {
  const {
    state,
    seatIndex,
    oppSeat,
    isAttacker,
    maxPower,
    maxCards,
    oppUnitCount,
    cardsAsc,
  } = params;
  const player = getPlayer(state, seatIndex);
  const opp = getPlayer(state, oppSeat);
  const oppMaxPower = Math.min(7, opp.power);
  const oppExpectedCards = Math.min(oppUnitCount, opp.combatCardIds.length);
  const oppExpected = Math.ceil(oppMaxPower * 0.75) + oppExpectedCards * 3;
  const neededToWin = isAttacker ? oppExpected : oppExpected + 1;

  const myMaxCardsPower = [...cardsAsc]
    .reverse()
    .slice(0, maxCards)
    .reduce((sum, id) => sum + getCombatCardPower(id), 0);
  const canStar =
    player.faction === "saxony" ||
    player.stars.filter((s) => s === "combat").length < 2;

  if (
    maxPower + myMaxCardsPower < neededToWin ||
    (!canStar && neededToWin > 6 && player.power <= 4)
  ) {
    return { powerDial: 0, combatCardIds: [] };
  }
  const reservePower = player.power >= 5 ? maxPower : Math.max(0, maxPower - 1);
  const dialFirst = Math.min(reservePower, neededToWin);
  const chosenCards = chooseCombatCardsUpTo(
    cardsAsc,
    maxCards,
    Math.max(0, neededToWin - dialFirst),
  );
  const cardSum = chosenCards.reduce(
    (sum, id) => sum + getCombatCardPower(id),
    0,
  );
  return {
    powerDial: Math.min(maxPower, Math.max(0, neededToWin - cardSum)),
    combatCardIds: chosenCards,
  };
}

function planSealedBid(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
  isAttacker: boolean,
): ScytheCommand {
  const combat = state.turn.activeCombat;
  if (combat === null) throw new Error("No active combat");
  const player = getPlayer(state, seatIndex);
  const oppSeat = isAttacker ? combat.defenderSeat : combat.attackerSeat;
  const maxPower = Math.min(7, player.power);
  const unitCount = isAttacker
    ? combat.attackerUnitCount
    : combat.defenderUnitCount;
  const hasWorkerOnHex = getUnitsOnHex(state, combat.hexId).some(
    (u) => u.ownerSeat === seatIndex && u.kind === "worker",
  );
  const maxCards = Math.min(
    player.combatCardIds.length,
    unitCount +
      (hasWorkerOnHex && player.unlockedMechAbilities.includes("peoples_army")
        ? 1
        : 0),
  );
  const cardsAsc = [...player.combatCardIds].toSorted(
    (a, b) => getCombatCardPower(a) - getCombatCardPower(b),
  );

  if (difficulty === "easy") {
    const noise = aiHashNoise(state.seed, state.seq, seatIndex, 9);
    const dial = Math.min(
      maxPower,
      Math.max(0, Math.round(maxPower * 0.45 + noise * 1.5)),
    );
    const cardIds =
      maxCards >= 1 && cardsAsc[0] !== undefined && noise > -0.2
        ? [cardsAsc[0]]
        : [];
    return {
      type: "SUBMIT_COMBAT_BID",
      seatIndex,
      powerDial: dial,
      combatCardIds: cardIds,
    };
  }

  const bid = computeMediumCombatBid({
    state,
    seatIndex,
    oppSeat,
    isAttacker,
    maxPower,
    maxCards,
    oppUnitCount: isAttacker
      ? combat.defenderUnitCount
      : combat.attackerUnitCount,
    cardsAsc,
  });
  return { type: "SUBMIT_COMBAT_BID", seatIndex, ...bid };
}

export function planCombatCommand(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand {
  const combat = state.turn.activeCombat;
  if (combat === null) throw new Error("No active combat");
  const isAttacker = seatIndex === combat.attackerSeat;

  if (combat.stage === "pre_combat") {
    const player = getPlayer(state, seatIndex);
    const opp = getPlayer(
      state,
      isAttacker ? combat.defenderSeat : combat.attackerSeat,
    );
    const noiseOk =
      Math.round(aiHashNoise(state.seed, state.seq, seatIndex, 5)) >= 0;
    const useArtillery =
      canUseArtillery(state, seatIndex) &&
      (difficulty === "medium"
        ? player.power >= 2 && opp.power >= 2
        : player.power >= 3 && noiseOk);
    return { type: "DECIDE_ARTILLERY", seatIndex, useArtillery };
  }

  return planSealedBid(state, seatIndex, difficulty, isAttacker);
}

function collectCostPayment(
  state: CanonicalGameState,
  seatIndex: number,
  cost: CostExpr,
): {
  readonly paidResourceIds: readonly string[];
  readonly paidCombatCardIds: readonly number[];
} {
  if (cost.kind === "resource") {
    return {
      paidResourceIds: pickCheapestPaidResources(
        state,
        seatIndex,
        cost.amount,
        cost.resourceType,
      ),
      paidCombatCardIds: [],
    };
  }
  if (cost.kind === "combatCard") {
    const cards = [...getPlayer(state, seatIndex).combatCardIds]
      .toSorted((a, b) => getCombatCardPower(a) - getCombatCardPower(b))
      .slice(0, cost.amount);
    return { paidResourceIds: [], paidCombatCardIds: cards };
  }
  if (cost.kind === "all") {
    const resIds: string[] = [];
    const cardIds: number[] = [];
    for (const sub of cost.costs) {
      const subPay = collectCostPayment(state, seatIndex, sub);
      resIds.push(...subPay.paidResourceIds);
      cardIds.push(...subPay.paidCombatCardIds);
    }
    return { paidResourceIds: resIds, paidCombatCardIds: cardIds };
  }
  return { paidResourceIds: [], paidCombatCardIds: [] };
}

function scoreCost(cost: CostExpr): number {
  switch (cost.kind) {
    case "free":
      return 0;
    case "coin":
      return cost.amount * 1.4;
    case "power":
      return cost.amount * 1.6;
    case "popularity":
      return cost.amount * 2.5;
    case "combatCard":
    case "resource":
      return cost.amount * 2;
    case "all":
      return cost.costs.reduce((sum, c) => sum + scoreCost(c), 0);
  }
}

function scoreEffect(effect: EffectExpr): number {
  switch (effect.kind) {
    case "gainCoin":
      return effect.amount * 1.5;
    case "gainPower":
      return effect.amount * 1.7;
    case "gainPopularity":
      return effect.amount * 2.6;
    case "drawCombatCard":
      return effect.amount * 2;
    case "gainResource":
      return effect.amount * 2.4;
    case "gainWorker":
      return effect.amount * 3.5;
    case "deployMech":
    case "enlistRecruit":
    case "upgrade":
      return 7;
    case "buildStructure":
      return 6.5;
    case "produceHexes":
      return effect.maxHexes * 3;
    case "sequence":
      return effect.effects.reduce((sum, e) => sum + scoreEffect(e), 0);
  }
}

type MutableChoices = {
  chosenHex: HexId | undefined;
  chosenMech: number | undefined;
  chosenStruct: EffectChoiceInput["chosenStructure"];
  chosenUpgrade: EffectChoiceInput["chosenUpgradeTrack"];
  chosenEnlistBottom: EffectChoiceInput["chosenEnlistBottom"];
  chosenRecruitBonus: EffectChoiceInput["chosenRecruitBonus"];
  produceHexIds: readonly string[];
  feasible: boolean;
};

function populateBuildLeaf(
  state: CanonicalGameState,
  seatIndex: number,
  expr: Extract<EffectExpr, { readonly kind: "buildStructure" }>,
  acc: MutableChoices,
): void {
  const struct = pickFirstAvailableStructure(state, seatIndex, undefined);
  if (struct === null) return;
  acc.chosenStruct = struct;
  const hex =
    pickBestControlledStructureHex(state, seatIndex, struct) ??
    pickValidBoardPlacementHex(state, seatIndex, expr.placement, true);
  if (hex === undefined || getStructureOnHex(state, hex) !== null) {
    acc.feasible = false;
  } else {
    acc.chosenHex = hex;
  }
}

function populateChoiceForLeaf(
  state: CanonicalGameState,
  seatIndex: number,
  expr: EffectExpr,
  acc: MutableChoices,
): void {
  if (
    expr.kind === "gainResource" ||
    expr.kind === "gainWorker" ||
    expr.kind === "deployMech"
  ) {
    const hex = pickValidBoardPlacementHex(
      state,
      seatIndex,
      expr.placement,
      false,
    );
    if (hex === undefined) acc.feasible = false;
    acc.chosenHex ??= hex;
    if (expr.kind === "deployMech") {
      acc.chosenMech =
        pickFirstAvailableMech(state, seatIndex, undefined) ?? acc.chosenMech;
    }
    return;
  }
  if (expr.kind === "buildStructure") {
    populateBuildLeaf(state, seatIndex, expr, acc);
    return;
  }
  if (expr.kind === "upgrade") {
    acc.chosenUpgrade =
      pickFirstUpgradePair(state, seatIndex, undefined) ?? acc.chosenUpgrade;
    return;
  }
  if (expr.kind === "enlistRecruit") {
    const pair = pickFirstEnlistPair(state, seatIndex, undefined);
    if (pair !== null) {
      acc.chosenEnlistBottom = pair.bottomAction;
      acc.chosenRecruitBonus = pair.recruitBonus;
    }
    return;
  }
  if (expr.kind === "produceHexes") {
    acc.produceHexIds = getPlayerWorkerHexIds(state, seatIndex).slice(
      0,
      expr.maxHexes,
    );
  }
}

function buildEffectChoices(
  state: CanonicalGameState,
  seatIndex: number,
  effect: EffectExpr,
): { readonly choices: EffectChoiceInput; readonly feasible: boolean } {
  const demand = getNeededResourceDemand(state, seatIndex);
  const rankedTypes: readonly ResourceType[] = (
    ["food", "wood", "metal", "oil"] as const
  ).toSorted((a, b) => demand[b] - demand[a]);
  const acc: MutableChoices = {
    chosenHex: undefined,
    chosenMech: undefined,
    chosenStruct: undefined,
    chosenUpgrade: undefined,
    chosenEnlistBottom: undefined,
    chosenRecruitBonus: undefined,
    produceHexIds: [],
    feasible: true,
  };
  const stack: EffectExpr[] = [effect];
  while (stack.length > 0) {
    const expr = stack.pop();
    if (expr === undefined) continue;
    if (expr.kind === "sequence") {
      stack.push(...expr.effects);
    } else {
      populateChoiceForLeaf(state, seatIndex, expr, acc);
    }
  }
  return {
    feasible: acc.feasible,
    choices: {
      chosenResourceTypes: [
        rankedTypes[0] ?? "food",
        rankedTypes[1] ?? "wood",
        rankedTypes[2] ?? "metal",
      ],
      chosenHexIds: acc.chosenHex === undefined ? [] : [acc.chosenHex],
      ...(acc.chosenMech === undefined
        ? {}
        : { chosenMechIndex: acc.chosenMech }),
      ...(acc.chosenStruct === undefined
        ? {}
        : { chosenStructure: acc.chosenStruct }),
      ...(acc.chosenUpgrade === undefined
        ? {}
        : { chosenUpgradeTrack: acc.chosenUpgrade }),
      ...(acc.chosenEnlistBottom === undefined
        ? {}
        : { chosenEnlistBottom: acc.chosenEnlistBottom }),
      ...(acc.chosenRecruitBonus === undefined
        ? {}
        : { chosenRecruitBonus: acc.chosenRecruitBonus }),
      produceHexIds: [...acc.produceHexIds],
    },
  };
}

function scoreOption(
  state: CanonicalGameState,
  seatIndex: number,
  cost: CostExpr,
  effect: EffectExpr,
): {
  readonly netScore: number;
  readonly feasible: boolean;
  readonly choices: EffectChoiceInput;
} {
  const { choices, feasible } = buildEffectChoices(state, seatIndex, effect);
  return feasible && canAffordCost(state, seatIndex, cost)
    ? {
        netScore: scoreEffect(effect) - scoreCost(cost),
        feasible: true,
        choices,
      }
    : { netScore: -999, feasible: false, choices };
}

export function planEncounterChoice(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand {
  const pending = state.turn.pendingEncounter;
  if (pending === null) throw new Error("No pending encounter");
  const player = getPlayer(state, seatIndex);
  const card = getEncounterCard(pending.cardId, state.config.printedCardRules);

  const scored = card.options
    .filter((opt) => !pending.chosenOptions.includes(opt.optionIndex))
    .map((opt) => {
      const evalRes = scoreOption(state, seatIndex, opt.cost, opt.effect);
      const noisy =
        difficulty === "easy"
          ? evalRes.netScore +
            aiHashNoise(state.seed, state.seq, seatIndex, opt.optionIndex) * 3
          : evalRes.netScore;
      return { opt, evalRes, score: evalRes.feasible ? noisy : -999 };
    })
    .toSorted((a, b) => b.score - a.score);

  const best = scored[0];
  if (
    player.faction === "polania" &&
    pending.chosenOptions.length === 1 &&
    (best?.evalRes.feasible !== true || best.score <= 1)
  ) {
    return { type: "FINISH_ENCOUNTER", seatIndex };
  }
  if (best === undefined) throw new Error("No encounter options available");
  const payment = collectCostPayment(state, seatIndex, best.opt.cost);
  return {
    type: "RESOLVE_ENCOUNTER",
    seatIndex,
    optionIndex: best.opt.optionIndex,
    paidResourceIds: [...payment.paidResourceIds],
    paidCombatCardIds: [...payment.paidCombatCardIds],
    choices: best.evalRes.choices,
    finishPolaniaEncounter:
      player.faction !== "polania" || pending.chosenOptions.length > 0,
  };
}

export function planClaimFactoryCard(
  state: CanonicalGameState,
  seatIndex: number,
  difficulty: AiDifficulty,
): ScytheCommand {
  let bestId = state.factoryPool[0] ?? 1;
  let bestScore = -999;
  for (const id of state.factoryPool) {
    const card = getFactoryCard(id);
    const evalRes = scoreOption(state, seatIndex, card.cost, card.effect);
    const base = evalRes.feasible
      ? evalRes.netScore
      : scoreEffect(card.effect) - scoreCost(card.cost) - 3;
    const score =
      difficulty === "easy"
        ? base + aiHashNoise(state.seed, state.seq, seatIndex, id) * 3
        : base;
    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return { type: "CLAIM_FACTORY_CARD", seatIndex, factoryCardId: bestId };
}

export function planTopFactory(
  state: CanonicalGameState,
  seatIndex: number,
): ScytheCommand | null {
  const player = getPlayer(state, seatIndex);
  if (player.factoryCardId === null) return null;
  const card = getFactoryCard(player.factoryCardId);
  const evalRes = scoreOption(state, seatIndex, card.cost, card.effect);
  if (!evalRes.feasible || evalRes.netScore <= 0) return null;
  const payment = collectCostPayment(state, seatIndex, card.cost);
  return {
    type: "TOP_FACTORY",
    seatIndex,
    paidResourceIds: [...payment.paidResourceIds],
    paidCombatCardIds: [...payment.paidCombatCardIds],
    choices: evalRes.choices,
  };
}
