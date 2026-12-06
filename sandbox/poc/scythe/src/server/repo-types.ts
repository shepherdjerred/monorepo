import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { canUseArtillery } from "#engine/combat/combat.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { LedgerDelta, UndoBarrierReason } from "#engine/types/ledger.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  FactionId,
  PlayerMatId,
} from "#engine/types/state.ts";
import type { GameSseHub } from "#server/sse.ts";
import {
  AiDifficultySchema,
  FactionIdSchema,
  GameConfigSchema,
  PlayerMatIdSchema,
  SeatSetupInputSchema,
  type ContractGameConfig,
  type CreateGameRequest,
  type GameSummary,
  type JoinGameRequest,
  type LedgerEventSummary,
  type SeatSetupInput,
  type SeatSummary,
  type SubmitCommandRequest,
  type UndoRequest,
} from "#shared/contract.ts";

export const StoredGameConfigSchema = GameConfigSchema.extend({
  matRulesVersion: z.union([z.literal(1), z.literal(2)]).default(1),
  printedStructureBonuses: z.boolean().default(false),
  printedCardRules: z.boolean().default(false),
  seatInputs: z.array(SeatSetupInputSchema).optional(),
});

export type StoredGameConfig = z.infer<typeof StoredGameConfigSchema>;

const PlayerStateSchema = z.object({
  seatIndex: z.number().int(),
  displayName: z.string(),
  aiDifficulty: AiDifficultySchema.nullable().default(null),
  faction: FactionIdSchema,
  playerMat: PlayerMatIdSchema,
  turnOrderPriority: z.number().int(),
  auctionBidCoins: z.number().int(),
  coins: z.number().int(),
  power: z.number().int(),
  popularity: z.number().int(),
  combatCardIds: z.array(z.number().int()),
  secretObjectiveIds: z.array(z.number().int()),
  completedObjectiveIds: z.array(z.number().int()),
  factoryCardId: z.number().int().nullable(),
  lastSectionIndex: z.number().int().nullable(),
  unlockedMechAbilities: z.array(
    z.enum([
      "riverwalk",
      "submerge",
      "camaraderie",
      "underpass",
      "disarm",
      "wayfare",
      "scout",
      "township",
      "peoples_army",
      "seawalk",
      "artillery",
      "speed",
    ]),
  ),
  upgradesDone: z.array(z.string()),
  enlistedBonuses: z.array(z.enum(["upgrade", "deploy", "build", "enlist"])),
  recruitClaimedTypes: z.array(
    z.enum(["power", "coin", "popularity", "combat_card"]),
  ),
  stars: z.array(
    z.enum([
      "upgrades",
      "mechs",
      "structures",
      "recruits",
      "workers",
      "objective",
      "combat",
      "popularity",
      "power",
    ]),
  ),
  coercionUsedThisTurn: z.boolean(),
});

const CombatBidSchema = z.object({
  powerDial: z.number().int(),
  combatCardIds: z.array(z.number().int()),
});

export const CanonicalGameStateSchema: z.ZodType<CanonicalGameState> = z.object(
  {
    seed: z.number().int(),
    seq: z.number().int(),
    prng: z.object({
      s0: z.number(),
      s1: z.number(),
      s2: z.number(),
      s3: z.number(),
    }),
    config: z.object({
      matRulesVersion: z.union([z.literal(1), z.literal(2)]).default(1),
      printedStructureBonuses: z.boolean().default(false),
      printedCardRules: z.boolean().default(false),
      playerCount: z.union([
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
      ]),
      banBrokenCombos: z.boolean(),
      enableCoinAuction: z.boolean(),
      allowSimultaneousOverlap: z.boolean(),
      hotseatMode: z.boolean(),
    }),
    phase: z.enum(["auction", "playing", "game_over"]),
    structureBonusId: z.enum([
      "adjacent_tunnels",
      "adjacent_lakes",
      "adjacent_encounters",
      "on_tunnels",
      "on_farms_tundras",
      "inline_structures",
    ]),
    players: z.array(PlayerStateSchema),
    units: z.record(
      z.string(),
      z.object({
        id: z.string(),
        ownerSeat: z.number().int(),
        kind: z.enum(["character", "mech", "worker"]),
        mechIndex: z.number().int().nullable(),
        location: z.string().nullable(),
      }),
    ),
    structures: z.record(
      z.string(),
      z.object({
        id: z.string(),
        ownerSeat: z.number().int(),
        kind: z.enum(["mill", "monument", "armory", "mine"]),
        location: z.string().nullable(),
      }),
    ),
    resources: z.record(
      z.string(),
      z.object({
        id: z.string(),
        type: z.enum(["food", "wood", "metal", "oil"]),
        hexId: z.string(),
      }),
    ),
    encounterTokens: z.array(z.string()),
    combatDrawPile: z.array(z.number().int()),
    combatDiscardPile: z.array(z.number().int()),
    encounterDrawPile: z.array(z.number().int()),
    encounterDiscardPile: z.array(z.number().int()),
    objectiveDrawPile: z.array(z.number().int()),
    factoryPool: z.array(z.number().int()),
    unusedFactoryPool: z.array(z.number().int()),
    auction: z
      .object({
        currentBidderSeat: z.number().int(),
        slots: z.array(
          z.object({
            comboIndex: z.number().int(),
            faction: FactionIdSchema,
            playerMat: PlayerMatIdSchema,
            currentBid: z.number().int().nullable(),
            holderSeat: z.number().int().nullable(),
          }),
        ),
        lockedSeats: z.array(z.number().int()),
      })
      .nullable(),
    turn: z.object({
      roundNumber: z.number().int(),
      activeSeat: z.number().int(),
      selectedSectionIndex: z
        .union([z.number().int(), z.literal("factory")])
        .nullable(),
      topRowCompleted: z.boolean(),
      bottomRowCompleted: z.boolean(),
      pendingCombats: z.array(z.string()),
      activeCombat: z
        .object({
          hexId: z.string(),
          attackerSeat: z.number().int(),
          defenderSeat: z.number().int(),
          attackerUnitCount: z.number().int(),
          defenderUnitCount: z.number().int(),
          stage: z.enum(["pre_combat", "sealed_bid"]),
          autoAbilitiesApplied: z.boolean(),
          artilleryResolved: z.boolean(),
          attackerBid: CombatBidSchema.nullable(),
          defenderBid: CombatBidSchema.nullable(),
        })
        .nullable(),
      pendingEncounter: z
        .object({
          hexId: z.string(),
          cardId: z.number().int(),
          chosenOptions: z.array(z.number().int()),
        })
        .nullable(),
      pendingFactoryClaim: z.boolean(),
      forcedWorkerRetreat: z.boolean().default(false),
      overlapPriorForcedWorkerRetreat: z.boolean().default(false),
      overlapPriorSeat: z.number().int().nullable(),
      overlapPriorSectionIndex: z.number().int().nullable(),
      overlapPriorBottomDone: z.boolean(),
      overlapNextActionTaken: z.boolean(),
      lastTurnStartSeq: z.number().int(),
      lastUndoBarrierSeq: z.number().int().default(0),
      lastUndoableActionLabel: z.string().nullable().default(null),
      undoBlockedReason: z.string().nullable(),
    }),
    finalScores: z
      .array(
        z.object({
          seatIndex: z.number().int(),
          faction: FactionIdSchema,
          playerMat: PlayerMatIdSchema,
          popularity: z.number().int(),
          popularityTier: z.union([z.literal(0), z.literal(1), z.literal(2)]),
          stars: z.number().int(),
          starCoins: z.number().int(),
          territoriesCount: z.number().int(),
          territoryCoins: z.number().int(),
          resourcePairs: z.number().int(),
          resourceCoins: z.number().int(),
          structureBonusScore: z.number().int(),
          treasuryCoins: z.number().int(),
          auctionDeduction: z.number().int(),
          totalScore: z.number().int(),
          rank: z.number().int(),
        }),
      )
      .nullable(),
    winnerSeat: z.number().int().nullable(),
  },
);

export const UndoBarrierSchema = z.enum([
  "ENCOUNTER_DRAWN",
  "COMBAT_CARD_DRAWN",
  "COMBAT_STARTED",
  "FACTORY_CARDS_INSPECTED",
  "OBJECTIVE_CLAIMED",
  "SIXTH_STAR_PLACED",
  "TURN_ENDED",
  "OVERLAP_HANDED_OFF",
  "AUCTION_ACTION",
]);

export type CreateGameRepoInput = CreateGameRequest & {
  readonly playerId: string;
};
export type JoinGameRepoInput = JoinGameRequest & { readonly playerId: string };
export type GetGameRepoInput = {
  readonly gameId: string;
  readonly playerId: string;
  readonly hotseatSeatOverride: number | null;
};
export type SubmitCommandRepoInput = SubmitCommandRequest & {
  readonly playerId: string;
  readonly hotseatSeatOverride: number | null;
};
export type UndoGameRepoInput = UndoRequest & {
  readonly playerId: string;
  readonly hotseatSeatOverride: number | null;
};
export type GetLedgerRepoInput = { readonly gameId: string };
export type GetReplayStateRepoInput = {
  readonly gameId: string;
  readonly targetSeq: number;
  readonly playerId: string;
  readonly hotseatSeatOverride: number | null;
};

export type CreateGameResult = {
  readonly game: GameSummary;
  readonly view: ViewerGameState | null;
  readonly mySeat: number | null;
};
export type JoinGameResult = {
  readonly game: GameSummary;
  readonly seatIndex: number;
  readonly view: ViewerGameState | null;
};
export type GetGameResult = {
  readonly summary: GameSummary;
  readonly view: ViewerGameState | null;
  readonly mySeat: number | null;
};
export type SubmitCommandResult = {
  readonly summary: GameSummary;
  readonly view: ViewerGameState;
  readonly deltas: readonly LedgerDelta[];
  readonly undoBarrier: UndoBarrierReason | null;
};
export type UndoGameResult = {
  readonly summary: GameSummary;
  readonly view: ViewerGameState;
};
export type StepAiRepoInput = {
  readonly gameId: string;
  readonly expectedVersion: number;
};
export type StepAiResult = {
  readonly stepped: boolean;
  readonly summary: GameSummary;
  readonly view: ViewerGameState;
  readonly deltas: readonly LedgerDelta[];
  readonly undoBarrier: UndoBarrierReason | null;
};
export type GetReplayStateResult = {
  readonly summary: GameSummary;
  readonly view: ViewerGameState;
};

export type ScytheRepository = {
  readonly sseHub: GameSseHub;
  readonly listGames: () => Promise<readonly GameSummary[]>;
  readonly createGame: (
    input: CreateGameRepoInput,
  ) => Promise<CreateGameResult>;
  readonly joinGame: (input: JoinGameRepoInput) => Promise<JoinGameResult>;
  readonly getGame: (input: GetGameRepoInput) => Promise<GetGameResult>;
  readonly submitCommand: (
    input: SubmitCommandRepoInput,
  ) => Promise<SubmitCommandResult>;
  readonly stepAi: (input: StepAiRepoInput) => Promise<StepAiResult>;
  readonly undoGame: (input: UndoGameRepoInput) => Promise<UndoGameResult>;
  readonly getLedger: (
    input: GetLedgerRepoInput,
  ) => Promise<readonly LedgerEventSummary[]>;
  readonly getReplayState: (
    input: GetReplayStateRepoInput,
  ) => Promise<GetReplayStateResult>;
};

const INVITE_CHARS = ["ABCDEFGH", "JKLMNPQR", "STUVWXYZ", "23456789"].join("");

function secureRandomInt(min: number, maxExclusive: number): number {
  const span = maxExclusive - min;
  const maxUint32 = 0x1_0000_0000;
  const limit = maxUint32 - (maxUint32 % span);
  const buf = new Uint32Array(1);
  let value = 0;
  do {
    crypto.getRandomValues(buf);
    value = buf[0] ?? 0;
  } while (value >= limit);
  return min + (value % span);
}

export function generateInviteCode(existing?: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += INVITE_CHARS[secureRandomInt(0, INVITE_CHARS.length)] ?? "S";
    }
    if (existing?.has(code) !== true) {
      return code;
    }
  }
  return crypto.randomUUID().slice(0, 6).toUpperCase();
}

export function generateSeed(): number {
  return secureRandomInt(1, 2_147_483_647);
}

export function toEngineConfig(
  config: ContractGameConfig & {
    readonly matRulesVersion?: 1 | 2;
    readonly printedStructureBonuses?: boolean;
    readonly printedCardRules?: boolean;
  },
): CreateGameInput["config"] {
  const pc = config.playerCount;
  const playerCount = pc === 2 || pc === 3 || pc === 4 || pc === 5 ? pc : 2;
  return {
    playerCount,
    matRulesVersion: config.matRulesVersion ?? 2,
    printedStructureBonuses: config.printedStructureBonuses ?? true,
    printedCardRules: config.printedCardRules ?? true,
    banBrokenCombos: config.banBrokenCombos,
    enableCoinAuction: config.enableCoinAuction,
    allowSimultaneousOverlap: config.allowSimultaneousOverlap,
    hotseatMode: config.hotseatMode,
  };
}

export function toSeatSpecs(
  seats: readonly SeatSetupInput[],
): CreateGameInput["seats"] {
  return seats.map((s) => ({
    displayName: s.displayName,
    ...(s.aiDifficulty === undefined ? {} : { aiDifficulty: s.aiDifficulty }),
    ...(s.faction === undefined ? {} : { faction: s.faction }),
    ...(s.playerMat === undefined ? {} : { playerMat: s.playerMat }),
  }));
}

export function deriveStatusFromState(
  state: CanonicalGameState,
): "AUCTION" | "ACTIVE" | "FINISHED" {
  if (state.phase === "game_over") return "FINISHED";
  return state.phase === "auction" ? "AUCTION" : "ACTIVE";
}

export function computeActiveSeats(state: CanonicalGameState): number[] {
  if (state.phase === "game_over") return [];
  if (state.phase === "auction") {
    return state.auction === null ? [] : [state.auction.currentBidderSeat];
  }
  const combat = state.turn.activeCombat;
  if (combat !== null) {
    if (combat.stage === "pre_combat") {
      return [combat.attackerSeat, combat.defenderSeat].filter((seat) =>
        canUseArtillery(state, seat),
      );
    }
    const seats: number[] = [];
    if (combat.attackerBid === null) seats.push(combat.attackerSeat);
    if (combat.defenderBid === null) seats.push(combat.defenderSeat);
    return seats;
  }
  const active = [state.turn.activeSeat];
  if (
    state.turn.overlapPriorSeat !== null &&
    !state.turn.overlapPriorBottomDone &&
    state.turn.overlapPriorSeat !== state.turn.activeSeat
  ) {
    active.push(state.turn.overlapPriorSeat);
  }
  return active;
}

export function computeLobbyToCanonicalMapping(
  input: CreateGameInput,
): readonly number[] {
  const tagged = createInitialGameState({
    ...input,
    seats: input.seats.map((s, idx) => ({
      ...s,
      displayName: `__seat_${String(idx)}__`,
    })),
  });
  return tagged.players.map((p) => {
    const match = /^__seat_(\d+)__$/u.exec(p.displayName);
    return match?.[1] === undefined ? p.seatIndex : Number(match[1]);
  });
}

export type AuctionSeatRemap = {
  readonly oldSeatIndex: number;
  readonly newSeatIndex: number;
  readonly faction: FactionId;
  readonly playerMat: PlayerMatId;
};

export function computeAuctionSeatRemap(
  prevState: CanonicalGameState,
  command: Extract<ScytheCommand, { readonly type: "PLACE_AUCTION_BID" }>,
  nextState: CanonicalGameState,
): readonly AuctionSeatRemap[] {
  const auction = prevState.auction;
  if (auction === null) return [];
  const updatedSlots = auction.slots.map((slot) =>
    slot.comboIndex === command.comboIndex
      ? { ...slot, holderSeat: command.seatIndex }
      : slot,
  );
  return nextState.players.map((player) => {
    const slot = updatedSlots.find(
      (s) => s.faction === player.faction && s.playerMat === player.playerMat,
    );
    return {
      oldSeatIndex: slot?.holderSeat ?? player.seatIndex,
      newSeatIndex: player.seatIndex,
      faction: player.faction,
      playerMat: player.playerMat,
    };
  });
}

export function resolveViewerSeat(params: {
  readonly hotseatMode: boolean;
  readonly hotseatSeatOverride: number | null;
  readonly playerId: string;
  readonly seats: readonly {
    readonly seatIndex: number;
    readonly playerId: string | null;
  }[];
  readonly activeSeats: readonly number[];
  readonly statePresent: boolean;
}): number | null {
  if (params.hotseatMode) {
    if (
      params.hotseatSeatOverride !== null &&
      params.hotseatSeatOverride >= 0 &&
      params.hotseatSeatOverride < params.seats.length
    ) {
      return params.hotseatSeatOverride;
    }
    if (params.statePresent && params.activeSeats[0] !== undefined) {
      return params.activeSeats[0];
    }
    return (
      params.seats.find((s) => s.playerId === params.playerId)?.seatIndex ??
      null
    );
  }
  return (
    params.seats.find((s) => s.playerId === params.playerId)?.seatIndex ?? null
  );
}

export function assertSeatAuthorization(params: {
  readonly hotseatMode: boolean;
  readonly playerCount: number;
  readonly seats: readonly {
    readonly seatIndex: number;
    readonly playerId: string | null;
    readonly aiDifficulty?: "easy" | "medium" | null | undefined;
  }[];
  readonly seatIndex: number;
  readonly playerId: string;
  readonly hotseatSeatOverride: number | null;
}): void {
  const seat = params.seats.find((s) => s.seatIndex === params.seatIndex);
  if (seat?.aiDifficulty !== undefined && seat.aiDifficulty !== null) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "AI-controlled seats cannot be commanded manually",
    });
  }
  if (params.hotseatMode) {
    if (
      params.hotseatSeatOverride !== null &&
      params.hotseatSeatOverride !== params.seatIndex
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "x-scythe-seat header does not match command seatIndex",
      });
    }
    if (params.seatIndex < 0 || params.seatIndex >= params.playerCount) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Invalid seatIndex",
      });
    }
    return;
  }
  if (seat?.playerId !== params.playerId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not control this seat",
    });
  }
}

export function resolveJoinTargetSeat<
  T extends {
    readonly seatIndex: number;
    readonly playerId: string | null;
    readonly aiDifficulty?: "easy" | "medium" | null | undefined;
  },
>(
  seats: readonly T[],
  input: { readonly seatIndex?: number | undefined; readonly playerId: string },
): T {
  const isAiSeat = (seat: T): boolean =>
    seat.aiDifficulty !== undefined && seat.aiDifficulty !== null;
  const target =
    input.seatIndex === undefined
      ? seats.find((s) => s.playerId === null && !isAiSeat(s))
      : seats.find((s) => s.seatIndex === input.seatIndex);
  if (target === undefined) {
    throw new TRPCError({
      code: input.seatIndex === undefined ? "CONFLICT" : "BAD_REQUEST",
      message:
        input.seatIndex === undefined ? "Game is full" : "Invalid seatIndex",
    });
  }
  if (isAiSeat(target)) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Seat is controlled by AI",
    });
  }
  if (target.playerId !== null && target.playerId !== input.playerId) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Seat is already claimed",
    });
  }
  return target;
}

export function buildSeatSummaries(params: {
  readonly seats: readonly {
    readonly seatIndex: number;
    readonly playerId: string | null;
    readonly aiDifficulty?: "easy" | "medium" | null | undefined;
    readonly faction: string | null;
    readonly playerMat: string | null;
    readonly displayName: string;
  }[];
  readonly state: CanonicalGameState | null;
}): SeatSummary[] {
  return [...params.seats]
    .toSorted((a, b) => a.seatIndex - b.seatIndex)
    .map((seat) => {
      const statePlayer = params.state?.players.find(
        (p) => p.seatIndex === seat.seatIndex,
      );
      const parsedFaction = FactionIdSchema.safeParse(
        statePlayer?.faction ?? seat.faction,
      );
      const parsedMat = PlayerMatIdSchema.safeParse(
        statePlayer?.playerMat ?? seat.playerMat,
      );
      const aiDifficulty =
        statePlayer?.aiDifficulty ?? seat.aiDifficulty ?? null;
      return {
        seatIndex: seat.seatIndex,
        displayName: statePlayer?.displayName ?? seat.displayName,
        aiDifficulty,
        claimed: seat.playerId !== null || aiDifficulty !== null,
        faction: parsedFaction.success ? parsedFaction.data : null,
        playerMat: parsedMat.success ? parsedMat.data : null,
      };
    });
}
