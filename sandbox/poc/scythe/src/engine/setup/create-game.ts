import { createPrngState, shuffleWithPrng } from "#engine/core/prng.ts";
import { INITIAL_ENCOUNTER_HEX_IDS } from "#engine/data/board.ts";
import { COMBAT_CARDS } from "#engine/data/combat-cards.ts";
import { ENCOUNTER_CARDS } from "#engine/data/encounters.ts";
import { FACTORY_CARDS } from "#engine/data/factory-cards.ts";
import { BASE_FACTION_IDS, FACTIONS } from "#engine/data/factions.ts";
import { OBJECTIVE_CARDS } from "#engine/data/objectives.ts";
import { BASE_PLAYER_MAT_IDS, PLAYER_MATS } from "#engine/data/player-mats.ts";
import { BASE_STRUCTURE_BONUS_IDS } from "#engine/data/structure-bonuses.ts";
import type {
  AiDifficulty,
  AuctionSlot,
  CanonicalGameState,
  FactionId,
  GameConfig,
  PlayerMatId,
  PlayerState,
  StructureEntity,
  UnitEntity,
} from "#engine/types/state.ts";

export type SeatSpec = {
  readonly displayName: string;
  readonly aiDifficulty?: AiDifficulty | null;
  readonly faction?: FactionId;
  readonly playerMat?: PlayerMatId;
};

export type CreateGameInput = {
  readonly seed: number;
  readonly config: GameConfig;
  readonly seats: readonly SeatSpec[];
};

const BANNED_PAIRS: ReadonlySet<string> = new Set([
  "rusviet:industrial",
  "crimea:patriotic",
]);

function assignCombos(
  count: number,
  banBrokenCombos: boolean,
  seats: readonly SeatSpec[],
  prngStart: ReturnType<typeof createPrngState>,
): {
  readonly combos: readonly {
    readonly faction: FactionId;
    readonly playerMat: PlayerMatId;
  }[];
  readonly nextPrng: ReturnType<typeof createPrngState>;
} {
  let prng = prngStart;
  const explicitlyChosen = seats.every(
    (s) => s.faction !== undefined && s.playerMat !== undefined,
  );
  if (explicitlyChosen) {
    const combos = seats.map((s) => {
      if (s.faction === undefined || s.playerMat === undefined) {
        throw new Error("Missing faction or playerMat");
      }
      if (banBrokenCombos && BANNED_PAIRS.has(`${s.faction}:${s.playerMat}`)) {
        throw new Error(
          `Combo ${s.faction} + ${s.playerMat} is banned by house rules`,
        );
      }
      return { faction: s.faction, playerMat: s.playerMat };
    });
    return { combos, nextPrng: prng };
  }

  const shufF = shuffleWithPrng(BASE_FACTION_IDS, prng);
  prng = shufF.nextPrng;
  let mats = [...BASE_PLAYER_MAT_IDS];
  for (let attempt = 0; attempt < 20; attempt++) {
    const shufM = shuffleWithPrng(mats, prng);
    prng = shufM.nextPrng;
    mats = [...shufM.items];
    const ok = shufF.items.slice(0, count).every((f, idx) => {
      const m = mats[idx];
      return (
        m !== undefined && (!banBrokenCombos || !BANNED_PAIRS.has(`${f}:${m}`))
      );
    });
    if (ok) break;
  }
  const combos = shufF.items.slice(0, count).map((faction, idx) => {
    const playerMat = mats[idx];
    if (playerMat === undefined) throw new Error("Player mat pool exhausted");
    return { faction, playerMat };
  });
  return { combos, nextPrng: prng };
}

export function buildPlayersAndPieces(
  combos: readonly {
    readonly seatIndex: number;
    readonly displayName: string;
    readonly aiDifficulty?: AiDifficulty | null;
    readonly faction: FactionId;
    readonly playerMat: PlayerMatId;
    readonly auctionBidCoins: number;
  }[],
  combatPile: number[],
  objectivePile: number[],
  matRulesVersion: 1 | 2 = 2,
): {
  readonly players: readonly PlayerState[];
  readonly units: Readonly<Record<string, UnitEntity>>;
  readonly structures: Readonly<Record<string, StructureEntity>>;
} {
  const ordered = [...combos].toSorted(
    (a, b) =>
      PLAYER_MATS[a.playerMat].turnOrderPriority -
      PLAYER_MATS[b.playerMat].turnOrderPriority,
  );
  const units: Record<string, UnitEntity> = {};
  const structures: Record<string, StructureEntity> = {};
  const players: PlayerState[] = [];

  for (const [seatIndex, item] of ordered.entries()) {
    const factionDef = FACTIONS[item.faction];
    const matDef = PLAYER_MATS[item.playerMat];
    const combatCardIds = combatPile.splice(0, factionDef.startingCombatCards);
    const secretObjectiveIds = objectivePile.splice(0, 2);

    players.push({
      seatIndex,
      displayName: item.displayName,
      aiDifficulty: item.aiDifficulty ?? null,
      faction: item.faction,
      playerMat: item.playerMat,
      turnOrderPriority:
        matRulesVersion === 1
          ? matDef.turnOrderPriority
          : BASE_PLAYER_MAT_IDS.indexOf(item.playerMat) + 1,
      auctionBidCoins: item.auctionBidCoins,
      coins: matDef.startingCoins,
      power: factionDef.startingPower,
      popularity: matDef.startingPopularity,
      combatCardIds,
      secretObjectiveIds,
      completedObjectiveIds: [],
      factoryCardId: null,
      lastSectionIndex: null,
      unlockedMechAbilities: [],
      upgradesDone: [],
      enlistedBonuses: [],
      recruitClaimedTypes: [],
      stars: [],
      coercionUsedThisTurn: false,
    });

    const charId = `u_${String(seatIndex)}_char`;
    units[charId] = {
      id: charId,
      ownerSeat: seatIndex,
      kind: "character",
      mechIndex: null,
      location: factionDef.homeBaseHexId,
    };

    for (let mIdx = 0; mIdx < 4; mIdx++) {
      const mId = `u_${String(seatIndex)}_m${String(mIdx)}`;
      units[mId] = {
        id: mId,
        ownerSeat: seatIndex,
        kind: "mech",
        mechIndex: mIdx,
        location: null,
      };
    }

    for (let wIdx = 0; wIdx < 8; wIdx++) {
      const wId = `u_${String(seatIndex)}_w${String(wIdx)}`;
      const startHex =
        wIdx < 2 ? (factionDef.startingWorkerHexIds[wIdx] ?? null) : null;
      units[wId] = {
        id: wId,
        ownerSeat: seatIndex,
        kind: "worker",
        mechIndex: null,
        location: startHex,
      };
    }

    const structKinds: readonly StructureEntity["kind"][] = [
      "mill",
      "monument",
      "armory",
      "mine",
    ];
    for (const kind of structKinds) {
      const sId = `s_${String(seatIndex)}_${kind}`;
      structures[sId] = {
        id: sId,
        ownerSeat: seatIndex,
        kind,
        location: null,
      };
    }
  }

  return { players, units, structures };
}

export function createInitialGameState(
  input: CreateGameInput,
): CanonicalGameState {
  const { seats, seed } = input;
  const config = {
    ...input.config,
    matRulesVersion: input.config.matRulesVersion ?? (2 as const),
    printedStructureBonuses: input.config.printedStructureBonuses ?? true,
    printedCardRules: input.config.printedCardRules ?? true,
  };
  if (seats.length !== config.playerCount) {
    throw new Error(
      `Expected ${String(config.playerCount)} seats, got ${String(seats.length)}`,
    );
  }

  let prng = createPrngState(seed);
  const combatShuf = shuffleWithPrng(
    COMBAT_CARDS.map((c) => c.id),
    prng,
  );
  prng = combatShuf.nextPrng;
  const combatPile = [...combatShuf.items];

  const encShuf = shuffleWithPrng(
    ENCOUNTER_CARDS.map((c) => c.id),
    prng,
  );
  prng = encShuf.nextPrng;

  const objShuf = shuffleWithPrng(
    OBJECTIVE_CARDS.map((c) => c.id),
    prng,
  );
  prng = objShuf.nextPrng;
  const objectivePile = [...objShuf.items];

  const facShuf = shuffleWithPrng(
    FACTORY_CARDS.map((c) => c.id),
    prng,
  );
  prng = facShuf.nextPrng;
  const factoryPool = facShuf.items.slice(0, config.playerCount + 1);
  const unusedFactoryPool = facShuf.items.slice(config.playerCount + 1);

  const bonusShuf = shuffleWithPrng(BASE_STRUCTURE_BONUS_IDS, prng);
  prng = bonusShuf.nextPrng;
  const structureBonusId = bonusShuf.items[0] ?? "adjacent_tunnels";

  const comboRes = assignCombos(
    config.playerCount,
    config.banBrokenCombos,
    seats,
    prng,
  );
  prng = comboRes.nextPrng;

  if (config.enableCoinAuction) {
    const slots: AuctionSlot[] = comboRes.combos.map((c, idx) => ({
      comboIndex: idx,
      faction: c.faction,
      playerMat: c.playerMat,
      currentBid: null,
      holderSeat: null,
    }));
    const placeholder = buildPlayersAndPieces(
      comboRes.combos.map((c, idx) => ({
        seatIndex: idx,
        displayName: seats[idx]?.displayName ?? `Player ${String(idx + 1)}`,
        aiDifficulty: seats[idx]?.aiDifficulty ?? null,
        faction: c.faction,
        playerMat: c.playerMat,
        auctionBidCoins: 0,
      })),
      combatPile,
      objectivePile,
      config.matRulesVersion,
    );
    return {
      seed,
      seq: 0,
      prng,
      config,
      phase: "auction",
      structureBonusId,
      players: placeholder.players,
      units: placeholder.units,
      structures: placeholder.structures,
      resources: {},
      encounterTokens: [...INITIAL_ENCOUNTER_HEX_IDS],
      combatDrawPile: combatPile,
      combatDiscardPile: [],
      encounterDrawPile: [...encShuf.items],
      encounterDiscardPile: [],
      objectiveDrawPile: objectivePile,
      factoryPool,
      unusedFactoryPool,
      auction: {
        currentBidderSeat: 0,
        slots,
        lockedSeats: [],
      },
      turn: {
        roundNumber: 1,
        activeSeat: 0,
        selectedSectionIndex: null,
        topRowCompleted: false,
        bottomRowCompleted: false,
        pendingCombats: [],
        activeCombat: null,
        pendingEncounter: null,
        pendingFactoryClaim: false,
        overlapPriorSeat: null,
        overlapPriorSectionIndex: null,
        overlapPriorBottomDone: false,
        overlapNextActionTaken: false,
        lastTurnStartSeq: 0,
        lastUndoBarrierSeq: 0,
        lastUndoableActionLabel: null,
        undoBlockedReason: null,
      },
      finalScores: null,
      winnerSeat: null,
    };
  }

  const built = buildPlayersAndPieces(
    comboRes.combos.map((c, idx) => ({
      seatIndex: idx,
      displayName: seats[idx]?.displayName ?? `Player ${String(idx + 1)}`,
      aiDifficulty: seats[idx]?.aiDifficulty ?? null,
      faction: c.faction,
      playerMat: c.playerMat,
      auctionBidCoins: 0,
    })),
    combatPile,
    objectivePile,
    config.matRulesVersion,
  );

  return {
    seed,
    seq: 0,
    prng,
    config,
    phase: "playing",
    structureBonusId,
    players: built.players,
    units: built.units,
    structures: built.structures,
    resources: {},
    encounterTokens: [...INITIAL_ENCOUNTER_HEX_IDS],
    combatDrawPile: combatPile,
    combatDiscardPile: [],
    encounterDrawPile: [...encShuf.items],
    encounterDiscardPile: [],
    objectiveDrawPile: objectivePile,
    factoryPool,
    unusedFactoryPool,
    auction: null,
    turn: {
      roundNumber: 1,
      activeSeat: 0,
      selectedSectionIndex: null,
      topRowCompleted: false,
      bottomRowCompleted: false,
      pendingCombats: [],
      activeCombat: null,
      pendingEncounter: null,
      pendingFactoryClaim: false,
      overlapPriorSeat: null,
      overlapPriorSectionIndex: null,
      overlapPriorBottomDone: false,
      overlapNextActionTaken: false,
      lastTurnStartSeq: 0,
      lastUndoBarrierSeq: 0,
      lastUndoableActionLabel: null,
      undoBlockedReason: null,
    },
    finalScores: null,
    winnerSeat: null,
  };
}
