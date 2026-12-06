import type {
  ObjectiveEvaluation,
  StructureBonusId,
} from "#engine/types/effects.ts";
import type {
  AiDifficulty,
  AuctionState,
  BottomActionId,
  CombatParticipantBid,
  FactionId,
  FinalScoreBreakdown,
  GameConfig,
  HexId,
  MechAbilityId,
  PlayerMatId,
  RecruitBonusKind,
  ResourceEntity,
  StarCategory,
  StructureEntity,
  UnitEntity,
} from "#engine/types/state.ts";

export type ViewerPlayerState = {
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
  readonly combatCardCount: number;
  readonly secretCombatCardIds: readonly number[] | null;
  readonly objectiveCount: number;
  readonly secretObjectiveIds: readonly number[] | null;
  readonly secretObjectiveProgress: Readonly<
    Record<number, ObjectiveEvaluation & { readonly claimable: boolean }>
  > | null;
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

export type ViewerCombatState = {
  readonly hexId: HexId;
  readonly attackerSeat: number;
  readonly defenderSeat: number;
  readonly attackerUnitCount: number;
  readonly defenderUnitCount: number;
  readonly stage: "pre_combat" | "sealed_bid";
  readonly artilleryResolved: boolean;
  readonly attackerBidStatus: "pending" | "locked";
  readonly defenderBidStatus: "pending" | "locked";
  readonly myBid: CombatParticipantBid | null;
};

export type ViewerTurnState = {
  readonly roundNumber: number;
  readonly activeSeat: number;
  readonly selectedSectionIndex: number | "factory" | null;
  readonly topRowCompleted: boolean;
  readonly bottomRowCompleted: boolean;
  readonly pendingCombats: readonly HexId[];
  readonly activeCombat: ViewerCombatState | null;
  readonly pendingEncounter: {
    readonly hexId: HexId;
    readonly cardId: number;
    readonly chosenOptions: readonly number[];
  } | null;
  readonly pendingFactoryClaim: boolean;
  readonly availableFactoryIds: readonly number[] | null;
  readonly overlapPriorSeat: number | null;
  readonly overlapPriorSectionIndex: number | null;
  readonly overlapPriorBottomDone: boolean;
  readonly overlapNextActionTaken: boolean;
  readonly canUndo: boolean;
  readonly canUndoStep: boolean;
  readonly canUndoTurn: boolean;
  readonly lastUndoableActionLabel: string | null;
  readonly undoBlockedReason: string | null;
};

export type ViewerGameState = {
  readonly seq: number;
  readonly viewerSeat: number | null;
  readonly config: GameConfig;
  readonly phase: "auction" | "playing" | "game_over";
  readonly structureBonusId: StructureBonusId;
  readonly players: readonly ViewerPlayerState[];
  readonly units: Readonly<Record<string, UnitEntity>>;
  readonly structures: Readonly<Record<string, StructureEntity>>;
  readonly resources: Readonly<Record<string, ResourceEntity>>;
  readonly encounterTokens: readonly HexId[];
  readonly combatDeckRemaining: number;
  readonly combatDiscardCount: number;
  readonly encounterDeckRemaining: number;
  readonly factoryPoolCount: number;
  readonly auction: AuctionState | null;
  readonly turn: ViewerTurnState;
  readonly finalScores: readonly FinalScoreBreakdown[] | null;
  readonly winnerSeat: number | null;
};
