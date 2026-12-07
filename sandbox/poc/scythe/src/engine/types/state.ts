import type { ResourceType, StructureBonusId } from "#engine/types/effects.ts";

export type FactionId = "polania" | "saxony" | "crimea" | "rusviet" | "nordic";

export type AiDifficulty = "easy" | "medium";

export type PlayerMatId =
  | "industrial"
  | "engineering"
  | "patriotic"
  | "mechanical"
  | "agricultural";

export type TopActionId = "move_gain" | "bolster" | "trade" | "produce";

export type BottomActionId = "upgrade" | "deploy" | "build" | "enlist";

export type StructureKind = "mill" | "monument" | "armory" | "mine";

export type UnitKind = "character" | "mech" | "worker";

export type MechAbilityId =
  | "riverwalk"
  | "submerge"
  | "camaraderie"
  | "underpass"
  | "disarm"
  | "wayfare"
  | "scout"
  | "township"
  | "peoples_army"
  | "seawalk"
  | "artillery"
  | "speed";

export type TerrainId =
  | "farm"
  | "forest"
  | "mountain"
  | "tundra"
  | "village"
  | "lake"
  | "factory"
  | "home";

export type EdgeDir = "NW" | "W" | "SW" | "NE" | "E" | "SE";

export type HexId = string;

export type StarCategory =
  | "upgrades"
  | "mechs"
  | "structures"
  | "recruits"
  | "workers"
  | "objective"
  | "combat"
  | "popularity"
  | "power";

export type RecruitBonusKind = "power" | "coin" | "popularity" | "combat_card";

export type PrngState = {
  readonly s0: number;
  readonly s1: number;
  readonly s2: number;
  readonly s3: number;
};

export type GameConfig = {
  readonly matRulesVersion?: 1 | 2;
  readonly printedStructureBonuses?: boolean;
  readonly printedCardRules?: boolean;
  readonly playerCount: 2 | 3 | 4 | 5;
  readonly banBrokenCombos: boolean;
  readonly enableCoinAuction: boolean;
  readonly allowSimultaneousOverlap: boolean;
  readonly hotseatMode: boolean;
};

export type HexDef = {
  readonly id: HexId;
  readonly x: number;
  readonly y: number;
  readonly q: number;
  readonly r: number;
  readonly terrain: TerrainId;
  readonly isTunnel: boolean;
  readonly startsWithEncounter: boolean;
  readonly homeFaction: FactionId | null;
  readonly neighbors: Readonly<Partial<Record<EdgeDir, HexId>>>;
  readonly riverEdges: readonly EdgeDir[];
};

export type UnitEntity = {
  readonly id: string;
  readonly ownerSeat: number;
  readonly kind: UnitKind;
  readonly mechIndex: number | null;
  /** `null` when the unit sits un-deployed on the player/faction mat. */
  readonly location: HexId | null;
};

export type StructureEntity = {
  readonly id: string;
  readonly ownerSeat: number;
  readonly kind: StructureKind;
  /** `null` when the structure has not yet been built on the board. */
  readonly location: HexId | null;
};

export type ResourceEntity = {
  readonly id: string;
  readonly type: ResourceType;
  readonly hexId: HexId;
};

export type CombatCardInstance = {
  readonly id: number;
  readonly power: 2 | 3 | 4 | 5;
};

export type PlayerState = {
  readonly seatIndex: number;
  readonly displayName: string;
  readonly aiDifficulty: AiDifficulty | null;
  readonly faction: FactionId;
  readonly playerMat: PlayerMatId;
  readonly turnOrderPriority: number;
  readonly auctionBidCoins: number;
  readonly coins: number;
  readonly power: number;
  readonly popularity: number;
  readonly combatCardIds: readonly number[];
  readonly secretObjectiveIds: readonly number[];
  readonly completedObjectiveIds: readonly number[];
  readonly factoryCardId: number | null;
  readonly lastSectionIndex: number | null;
  readonly unlockedMechAbilities: readonly MechAbilityId[];
  readonly upgradesDone: readonly string[];
  readonly enlistedBonuses: readonly BottomActionId[];
  readonly recruitClaimedTypes: readonly RecruitBonusKind[];
  readonly stars: readonly StarCategory[];
  readonly coercionUsedThisTurn: boolean;
};

export type CombatParticipantBid = {
  readonly powerDial: number;
  readonly combatCardIds: readonly number[];
};

export type ActiveCombatState = {
  readonly hexId: HexId;
  readonly attackerSeat: number;
  readonly defenderSeat: number;
  readonly attackerUnitCount: number;
  readonly defenderUnitCount: number;
  readonly stage: "pre_combat" | "sealed_bid";
  readonly autoAbilitiesApplied: boolean;
  readonly artilleryResolved: boolean;
  readonly attackerBid: CombatParticipantBid | null;
  readonly defenderBid: CombatParticipantBid | null;
};

export type TurnState = {
  readonly roundNumber: number;
  readonly activeSeat: number;
  readonly forcedWorkerRetreat?: boolean;
  readonly overlapPriorForcedWorkerRetreat?: boolean;
  readonly selectedSectionIndex: number | "factory" | null;
  readonly topRowCompleted: boolean;
  readonly bottomRowCompleted: boolean;
  readonly pendingCombats: readonly HexId[];
  readonly activeCombat: ActiveCombatState | null;
  readonly pendingEncounter: {
    readonly hexId: HexId;
    readonly cardId: number;
    readonly chosenOptions: readonly number[];
  } | null;
  readonly pendingFactoryClaim: boolean;
  readonly overlapPriorSeat: number | null;
  readonly overlapPriorSectionIndex: number | null;
  readonly overlapPriorBottomDone: boolean;
  readonly overlapNextActionTaken: boolean;
  readonly lastTurnStartSeq: number;
  readonly lastUndoBarrierSeq: number;
  readonly lastUndoableActionLabel: string | null;
  readonly undoBlockedReason: string | null;
};

export type AuctionSlot = {
  readonly comboIndex: number;
  readonly faction: FactionId;
  readonly playerMat: PlayerMatId;
  readonly currentBid: number | null;
  readonly holderSeat: number | null;
};

export type AuctionState = {
  readonly currentBidderSeat: number;
  readonly slots: readonly AuctionSlot[];
  readonly lockedSeats: readonly number[];
};

export type FinalScoreBreakdown = {
  readonly seatIndex: number;
  readonly faction: FactionId;
  readonly playerMat: PlayerMatId;
  readonly popularity: number;
  readonly popularityTier: 0 | 1 | 2;
  readonly stars: number;
  readonly starCoins: number;
  readonly territoriesCount: number;
  readonly territoryCoins: number;
  readonly resourcePairs: number;
  readonly resourceCoins: number;
  readonly structureBonusScore: number;
  readonly treasuryCoins: number;
  readonly auctionDeduction: number;
  readonly totalScore: number;
  readonly rank: number;
};

export type CanonicalGameState = {
  readonly seed: number;
  readonly seq: number;
  readonly prng: PrngState;
  readonly config: GameConfig;
  readonly phase: "auction" | "playing" | "game_over";
  readonly structureBonusId: StructureBonusId;
  readonly players: readonly PlayerState[];
  readonly units: Readonly<Record<string, UnitEntity>>;
  readonly structures: Readonly<Record<string, StructureEntity>>;
  readonly resources: Readonly<Record<string, ResourceEntity>>;
  readonly encounterTokens: readonly HexId[];
  readonly combatDrawPile: readonly number[];
  readonly combatDiscardPile: readonly number[];
  readonly encounterDrawPile: readonly number[];
  readonly encounterDiscardPile: readonly number[];
  readonly objectiveDrawPile: readonly number[];
  readonly factoryPool: readonly number[];
  readonly unusedFactoryPool: readonly number[];
  readonly auction: AuctionState | null;
  readonly turn: TurnState;
  readonly finalScores: readonly FinalScoreBreakdown[] | null;
  readonly winnerSeat: number | null;
};
