import { TRPCError } from "@trpc/server";
import {
  chooseNextAiCommand,
  findActionableAiSeat,
} from "#engine/ai/ai-policy.ts";
import { applyCommand } from "#engine/core/apply.ts";
import { projectGameState } from "#engine/core/projection.ts";
import {
  computeUndoTargetSeq,
  replayCommands,
  type LedgerCommandRecord,
} from "#engine/core/replay.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { AiDifficulty, CanonicalGameState } from "#engine/types/state.ts";
import {
  assertSeatAuthorization,
  buildSeatSummaries,
  computeActiveSeats,
  computeAuctionSeatRemap,
  computeLobbyToCanonicalMapping,
  deriveStatusFromState,
  generateInviteCode,
  generateSeed,
  resolveJoinTargetSeat,
  resolveViewerSeat,
  toEngineConfig,
  toSeatSpecs,
  type CreateGameRepoInput,
  type GetGameRepoInput,
  type GetReplayStateRepoInput,
  type JoinGameRepoInput,
  type ScytheRepository,
  type StepAiRepoInput,
  type SubmitCommandRepoInput,
  type UndoGameRepoInput,
} from "#server/repo-types.ts";
import { createGameSseHub, type GameSseHub } from "#server/sse.ts";
import type {
  ContractGameConfig,
  GameSummary,
  LedgerEventSummary,
  SeatSetupInput,
} from "#shared/contract.ts";

type MemorySeat = {
  seatIndex: number;
  playerId: string | null;
  aiDifficulty: AiDifficulty | null;
  displayName: string;
  faction: string | null;
  playerMat: string | null;
};

type MemoryEvent = {
  seq: number;
  actorSeatIndex: number;
  commandType: string;
  commandJson: ScytheCommand;
  deltasJson: unknown;
  undoBarrier: LedgerCommandRecord["undoBarrier"];
  rolledBack: boolean;
  createdAt: string;
};

type MemoryGame = {
  id: string;
  inviteCode: string;
  status: "LOBBY" | "AUCTION" | "ACTIVE" | "FINISHED";
  config: ContractGameConfig;
  seatInputs: SeatSetupInput[];
  seed: number;
  version: number;
  state: CanonicalGameState | null;
  activeSeats: number[];
  seats: MemorySeat[];
  events: MemoryEvent[];
  createdAt: string;
  updatedAt: string;
};

function toSummary(game: MemoryGame): GameSummary {
  return {
    id: game.id,
    inviteCode: game.inviteCode,
    status: game.status,
    version: game.version,
    playerCount: game.config.playerCount,
    hotseatMode: game.config.hotseatMode,
    roundNumber: game.state?.turn.roundNumber ?? 0,
    activeSeats: game.activeSeats,
    seats: buildSeatSummaries({ seats: game.seats, state: game.state }),
    createdAt: game.createdAt,
    updatedAt: game.updatedAt,
  };
}

function initializeGameFromLobby(game: MemoryGame): CanonicalGameState {
  const initialInput: CreateGameInput = {
    seed: game.seed,
    config: toEngineConfig(game.config),
    seats: toSeatSpecs(game.seatInputs),
  };
  let canonical: CanonicalGameState;
  try {
    canonical = createInitialGameState(initialInput);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        error instanceof Error ? error.message : "Failed to initialize game",
    });
  }
  const mapping = computeLobbyToCanonicalMapping(initialInput);
  const prevSeats = [...game.seats];
  game.seats = canonical.players.map((player, canonIdx) => {
    const lobbyIdx = mapping[canonIdx] ?? canonIdx;
    const prev = prevSeats.find((s) => s.seatIndex === lobbyIdx);
    return {
      seatIndex: player.seatIndex,
      playerId: prev?.playerId ?? null,
      aiDifficulty: player.aiDifficulty,
      displayName: player.displayName,
      faction: player.faction,
      playerMat: player.playerMat,
    };
  });
  game.state = canonical;
  game.status = deriveStatusFromState(canonical);
  game.activeSeats = computeActiveSeats(canonical);
  return canonical;
}

function requireGame(
  games: Map<string, MemoryGame>,
  gameId: string,
): MemoryGame {
  const game = games.get(gameId);
  if (game === undefined) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Game not found" });
  }
  return game;
}

function viewerSeatForGame(
  game: MemoryGame,
  playerId: string,
  hotseatSeatOverride: number | null,
): number | null {
  return resolveViewerSeat({
    hotseatMode: game.config.hotseatMode,
    hotseatSeatOverride,
    playerId,
    seats: game.seats,
    activeSeats: game.activeSeats,
    statePresent: game.state !== null,
  });
}

function commitCommandInMemory(
  game: MemoryGame,
  prevState: CanonicalGameState,
  command: ScytheCommand,
  sseHub: GameSseHub,
) {
  let result: ReturnType<typeof applyCommand>;
  try {
    result = applyCommand(prevState, command);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid command",
    });
  }

  const nextState = result.nextState;
  if (
    command.type === "PLACE_AUCTION_BID" &&
    prevState.phase === "auction" &&
    nextState.phase === "playing"
  ) {
    const remap = computeAuctionSeatRemap(prevState, command, nextState);
    const oldSeats = [...game.seats];
    game.seats = remap.map((entry) => {
      const old = oldSeats.find((s) => s.seatIndex === entry.oldSeatIndex);
      return {
        seatIndex: entry.newSeatIndex,
        playerId: old?.playerId ?? null,
        aiDifficulty: old?.aiDifficulty ?? null,
        displayName:
          old?.displayName ?? `Player ${String(entry.newSeatIndex + 1)}`,
        faction: entry.faction,
        playerMat: entry.playerMat,
      };
    });
  }

  const now = new Date().toISOString();
  game.events = game.events.filter(
    (ev) => !(ev.rolledBack && ev.seq >= nextState.seq),
  );
  game.events.push({
    seq: nextState.seq,
    actorSeatIndex: command.seatIndex,
    commandType: command.type,
    commandJson: command,
    deltasJson: result.deltas,
    undoBarrier: result.undoBarrier,
    rolledBack: false,
    createdAt: now,
  });
  game.version += 1;
  game.state = nextState;
  game.status = deriveStatusFromState(nextState);
  game.activeSeats = computeActiveSeats(nextState);
  game.updatedAt = now;

  sseHub.publish({
    type: "state_updated",
    gameId: game.id,
    version: game.version,
    seq: nextState.seq,
  });
  return { nextState, deltas: result.deltas, undoBarrier: result.undoBarrier };
}

function applyCommandInMemory(
  game: MemoryGame,
  input: SubmitCommandRepoInput,
  sseHub: GameSseHub,
) {
  if (game.version !== input.expectedVersion) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Version mismatch; refresh game state",
    });
  }
  if (
    game.status === "LOBBY" ||
    game.status === "FINISHED" ||
    game.state === null
  ) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Game is not active" });
  }
  assertSeatAuthorization({
    hotseatMode: game.config.hotseatMode,
    playerCount: game.config.playerCount,
    seats: game.seats,
    seatIndex: input.command.seatIndex,
    playerId: input.playerId,
    hotseatSeatOverride: input.hotseatSeatOverride,
  });

  const committed = commitCommandInMemory(
    game,
    game.state,
    input.command,
    sseHub,
  );
  const viewerSeat = viewerSeatForGame(
    game,
    input.playerId,
    input.hotseatSeatOverride,
  );
  return {
    summary: toSummary(game),
    view: projectGameState(committed.nextState, viewerSeat),
    deltas: committed.deltas,
    undoBarrier: committed.undoBarrier,
  };
}

function stepAiInMemory(
  game: MemoryGame,
  input: StepAiRepoInput,
  sseHub: GameSseHub,
) {
  if (game.version !== input.expectedVersion) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Version mismatch; refresh game state",
    });
  }
  if (game.status === "LOBBY" || game.state === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Game has not started",
    });
  }
  if (game.status === "FINISHED") {
    return {
      stepped: false,
      summary: toSummary(game),
      view: projectGameState(game.state, null),
      deltas: [],
      undoBarrier: null,
    };
  }
  const aiSeat = findActionableAiSeat(game.state);
  if (aiSeat === null) {
    return {
      stepped: false,
      summary: toSummary(game),
      view: projectGameState(game.state, null),
      deltas: [],
      undoBarrier: null,
    };
  }
  const cmd = chooseNextAiCommand(game.state, aiSeat);
  const committed = commitCommandInMemory(game, game.state, cmd, sseHub);
  return {
    stepped: true,
    summary: toSummary(game),
    view: projectGameState(committed.nextState, null),
    deltas: committed.deltas,
    undoBarrier: committed.undoBarrier,
  };
}

function undoInMemory(
  game: MemoryGame,
  input: UndoGameRepoInput,
  sseHub: GameSseHub,
) {
  if (game.version !== input.expectedVersion) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Version mismatch; refresh game state",
    });
  }
  if (game.status !== "ACTIVE" || game.state === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Undo is only available during active play",
    });
  }
  assertSeatAuthorization({
    hotseatMode: game.config.hotseatMode,
    playerCount: game.config.playerCount,
    seats: game.seats,
    seatIndex: input.seatIndex,
    playerId: input.playerId,
    hotseatSeatOverride: input.hotseatSeatOverride,
  });
  if (input.seatIndex !== game.state.turn.activeSeat) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Only the active seat can undo",
    });
  }

  const activeRecords: LedgerCommandRecord[] = game.events
    .filter((ev) => !ev.rolledBack)
    .toSorted((a, b) => a.seq - b.seq)
    .map((ev) => ({
      seq: ev.seq,
      command: ev.commandJson,
      undoBarrier: ev.undoBarrier,
    }));

  let targetSeq: number;
  try {
    targetSeq = computeUndoTargetSeq(game.state, activeRecords, input.mode);
  } catch (error) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: error instanceof Error ? error.message : "Undo blocked",
    });
  }

  const replayed = replayCommands(
    {
      seed: game.seed,
      config: toEngineConfig(game.config),
      seats: toSeatSpecs(game.seatInputs),
    },
    activeRecords,
    targetSeq,
  );
  for (const ev of game.events) {
    if (!ev.rolledBack && ev.seq > targetSeq) ev.rolledBack = true;
  }
  game.version += 1;
  game.state = replayed;
  game.status = deriveStatusFromState(replayed);
  game.activeSeats = computeActiveSeats(replayed);
  game.updatedAt = new Date().toISOString();

  sseHub.publish({
    type: "state_updated",
    gameId: game.id,
    version: game.version,
    seq: replayed.seq,
  });
  const viewerSeat = viewerSeatForGame(
    game,
    input.playerId,
    input.hotseatSeatOverride,
  );
  return {
    summary: toSummary(game),
    view: projectGameState(replayed, viewerSeat),
  };
}

function joinInMemory(
  games: Map<string, MemoryGame>,
  input: JoinGameRepoInput,
  sseHub: GameSseHub,
) {
  const code = input.inviteCode.trim().toUpperCase();
  const game = [...games.values()].find((g) => g.inviteCode === code);
  if (game === undefined) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
  }
  const existing = game.seats.find((s) => s.playerId === input.playerId);
  if (
    existing !== undefined &&
    (input.seatIndex === undefined || input.seatIndex === existing.seatIndex)
  ) {
    return {
      game: toSummary(game),
      seatIndex: existing.seatIndex,
      view:
        game.state === null
          ? null
          : projectGameState(game.state, existing.seatIndex),
    };
  }
  if (game.status === "FINISHED") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Game is already finished",
    });
  }

  const targetSeat = resolveJoinTargetSeat(game.seats, input);
  targetSeat.playerId = input.playerId;
  targetSeat.displayName = input.displayName;
  const lobbyInput = game.seatInputs[targetSeat.seatIndex];
  if (lobbyInput !== undefined) {
    game.seatInputs[targetSeat.seatIndex] = {
      ...lobbyInput,
      displayName: input.displayName,
    };
  }
  game.version += 1;
  game.updatedAt = new Date().toISOString();

  let assignedSeat = targetSeat.seatIndex;
  if (
    game.status === "LOBBY" &&
    game.seats.every((s) => s.playerId !== null || s.aiDifficulty !== null)
  ) {
    const canonical = initializeGameFromLobby(game);
    assignedSeat =
      game.seats.find((s) => s.playerId === input.playerId)?.seatIndex ??
      assignedSeat;
    sseHub.publish({
      type: "state_updated",
      gameId: game.id,
      version: game.version,
      seq: canonical.seq,
    });
  }
  return {
    game: toSummary(game),
    seatIndex: assignedSeat,
    view:
      game.state === null ? null : projectGameState(game.state, assignedSeat),
  };
}

export function createMemoryRepo(options?: {
  readonly sseHub?: GameSseHub;
}): ScytheRepository {
  const sseHub = options?.sseHub ?? createGameSseHub();
  const games = new Map<string, MemoryGame>();

  return {
    sseHub,
    listGames() {
      const sorted = [...games.values()].toSorted((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
      return Promise.resolve(sorted.map((g) => toSummary(g)));
    },
    createGame(input: CreateGameRepoInput) {
      if (input.seats.length !== input.config.playerCount) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Expected ${String(input.config.playerCount)} seats`,
        });
      }
      const existingCodes = new Set(
        [...games.values()].map((g) => g.inviteCode),
      );
      const now = new Date().toISOString();
      const seatInputs = input.seats.map((seat, idx) =>
        idx === 0 &&
        (seat.aiDifficulty === undefined || seat.aiDifficulty === null)
          ? { ...seat, displayName: input.hostDisplayName }
          : seat,
      );
      const seats: MemorySeat[] = seatInputs.map((seat, idx) => {
        const aiDifficulty = seat.aiDifficulty ?? null;
        const claimedByHost =
          aiDifficulty === null &&
          (idx === 0 || (input.startImmediately && input.config.hotseatMode));
        return {
          seatIndex: idx,
          playerId: claimedByHost ? input.playerId : null,
          aiDifficulty,
          displayName: seat.displayName,
          faction: seat.faction ?? null,
          playerMat: seat.playerMat ?? null,
        };
      });
      const game: MemoryGame = {
        id: crypto.randomUUID(),
        inviteCode: generateInviteCode(existingCodes),
        status: "LOBBY",
        config: input.config,
        seatInputs,
        seed: input.seed ?? generateSeed(),
        version: 0,
        state: null,
        activeSeats: [],
        seats,
        events: [],
        createdAt: now,
        updatedAt: now,
      };
      if (
        input.startImmediately ||
        seats.every((s) => s.playerId !== null || s.aiDifficulty !== null)
      ) {
        initializeGameFromLobby(game);
      }
      games.set(game.id, game);
      const viewerSeat = viewerSeatForGame(game, input.playerId, null);
      return Promise.resolve({
        game: toSummary(game),
        view:
          game.state === null ? null : projectGameState(game.state, viewerSeat),
        mySeat: viewerSeat,
      });
    },
    joinGame: (input: JoinGameRepoInput) =>
      Promise.resolve(joinInMemory(games, input, sseHub)),
    getGame(input: GetGameRepoInput) {
      const game = requireGame(games, input.gameId);
      const viewerSeat = viewerSeatForGame(
        game,
        input.playerId,
        input.hotseatSeatOverride,
      );
      return Promise.resolve({
        summary: toSummary(game),
        view:
          game.state === null ? null : projectGameState(game.state, viewerSeat),
        mySeat: viewerSeat,
      });
    },
    submitCommand: (input: SubmitCommandRepoInput) =>
      Promise.resolve(
        applyCommandInMemory(requireGame(games, input.gameId), input, sseHub),
      ),
    stepAi: (input: StepAiRepoInput) =>
      Promise.resolve(
        stepAiInMemory(requireGame(games, input.gameId), input, sseHub),
      ),
    undoGame: (input: UndoGameRepoInput) =>
      Promise.resolve(
        undoInMemory(requireGame(games, input.gameId), input, sseHub),
      ),
    getLedger({ gameId }) {
      const game = requireGame(games, gameId);
      const list: LedgerEventSummary[] = game.events
        .toSorted((a, b) => a.seq - b.seq)
        .map((ev) => ({
          seq: ev.seq,
          actorSeatIndex: ev.actorSeatIndex,
          commandType: ev.commandType,
          commandJson: ev.commandJson,
          deltasJson: ev.deltasJson,
          undoBarrier: ev.undoBarrier,
          rolledBack: ev.rolledBack,
          createdAt: ev.createdAt,
        }));
      return Promise.resolve(list);
    },
    getReplayState(input: GetReplayStateRepoInput) {
      const game = requireGame(games, input.gameId);
      if (game.status === "LOBBY") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Game has not started",
        });
      }
      const activeRecords: LedgerCommandRecord[] = game.events
        .filter((ev) => !ev.rolledBack)
        .toSorted((a, b) => a.seq - b.seq)
        .map((ev) => ({
          seq: ev.seq,
          command: ev.commandJson,
          undoBarrier: ev.undoBarrier,
        }));
      const replayed = replayCommands(
        {
          seed: game.seed,
          config: toEngineConfig(game.config),
          seats: toSeatSpecs(game.seatInputs),
        },
        activeRecords,
        input.targetSeq,
      );
      const viewerSeat = viewerSeatForGame(
        game,
        input.playerId,
        input.hotseatSeatOverride,
      );
      return Promise.resolve({
        summary: toSummary(game),
        view: projectGameState(replayed, viewerSeat),
      });
    },
  };
}
