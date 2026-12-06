import { publicHistory } from "#server/public-history.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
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
import {
  ScytheCommandSchema,
  type ScytheCommand,
} from "#engine/types/commands.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";
import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import { hashPlayerToken } from "#server/auth.ts";
import {
  assertSeatAuthorization,
  buildSeatSummaries,
  CanonicalGameStateSchema,
  computeActiveSeats,
  computeAuctionSeatRemap,
  computeLobbyToCanonicalMapping,
  deriveStatusFromState,
  generateInviteCode,
  generateSeed,
  resolveJoinTargetSeat,
  resolveViewerSeat,
  StoredGameConfigSchema,
  toEngineConfig,
  toSeatSpecs,
  UndoBarrierSchema,
  type CreateGameRepoInput,
  type GetGameRepoInput,
  type GetReplayStateRepoInput,
  type JoinGameRepoInput,
  type ScytheRepository,
  type StepAiRepoInput,
  type StoredGameConfig,
  type SubmitCommandRepoInput,
  type UndoGameRepoInput,
} from "#server/repo-types.ts";
import { createGameSseHub, type GameSseHub } from "#server/sse.ts";
import type { GameSummary, SeatSetupInput } from "#shared/contract.ts";

type GameWithSeats = Prisma.GameGetPayload<{
  include: { seats: { include: { player: true } } };
}>;
const ActiveSeatsArraySchema = z.array(z.number().int());
const gameInclude = {
  seats: { include: { player: true }, orderBy: { seatIndex: "asc" as const } },
};

function toJsonObject(value: unknown): Prisma.InputJsonValue {
  const serialized = JSON.stringify(value);
  return z.record(z.string(), z.json()).parse(JSON.parse(serialized));
}

function toJsonArray(value: unknown): Prisma.InputJsonValue {
  const serialized = JSON.stringify(value);
  return z.array(z.json()).parse(JSON.parse(serialized));
}

function parseCanonicalState(
  raw: Prisma.JsonValue | null,
): CanonicalGameState | null {
  return raw === null ? null : CanonicalGameStateSchema.parse(raw);
}

function enrichSeatsWithAi(
  seats: GameWithSeats["seats"],
  config: StoredGameConfig,
  state: CanonicalGameState | null,
) {
  const seatInputs = config.seatInputs ?? [];
  return seats.map((s) => ({
    id: s.id,
    seatIndex: s.seatIndex,
    playerId: s.playerId,
    aiDifficulty:
      state?.players.find((p) => p.seatIndex === s.seatIndex)?.aiDifficulty ??
      seatInputs[s.seatIndex]?.aiDifficulty ??
      null,
    faction: s.faction,
    playerMat: s.playerMat,
    displayName:
      s.player?.displayName ??
      seatInputs[s.seatIndex]?.displayName ??
      `Seat ${String(s.seatIndex + 1)}`,
  }));
}

function buildInitialInputFromRow(
  seed: number,
  stored: StoredGameConfig,
  seats: GameWithSeats["seats"],
): CreateGameInput {
  const seatInputs: SeatSetupInput[] =
    stored.seatInputs ??
    [...seats]
      .toSorted((a, b) => a.seatIndex - b.seatIndex)
      .map((s) => ({
        displayName:
          s.player?.displayName ?? `Player ${String(s.seatIndex + 1)}`,
      }));
  return {
    seed,
    config: toEngineConfig(stored),
    seats: toSeatSpecs(seatInputs),
  };
}

function toSummary(row: GameWithSeats): GameSummary {
  const config = StoredGameConfigSchema.parse(row.configJson);
  const state = parseCanonicalState(row.stateSnapshotJson);
  return {
    id: row.id,
    inviteCode: row.inviteCode,
    status: row.status,
    version: row.version,
    playerCount: config.playerCount,
    hotseatMode: config.hotseatMode,
    roundNumber: state?.turn.roundNumber ?? 0,
    activeSeats: ActiveSeatsArraySchema.parse(row.activeSeatsJson),
    seats: buildSeatSummaries({
      seats: enrichSeatsWithAi(row.seats, config, state),
      state,
    }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function upsertPlayerProfile(
  tx: Prisma.TransactionClient,
  playerId: string,
  displayName: string,
): Promise<void> {
  await tx.playerProfile.upsert({
    where: { id: playerId },
    create: { id: playerId, displayName, tokenHash: hashPlayerToken(playerId) },
    update: { displayName },
  });
}

async function replaceGameSeats(
  tx: Prisma.TransactionClient,
  gameId: string,
  seats: readonly {
    readonly seatIndex: number;
    readonly playerId: string | null;
    readonly faction: string | null;
    readonly playerMat: string | null;
  }[],
): Promise<void> {
  await tx.gameSeat.deleteMany({ where: { gameId } });
  await tx.gameSeat.createMany({ data: seats.map((s) => ({ gameId, ...s })) });
}

function buildCanonicalSeatsFromLobby(params: {
  readonly initialInput: CreateGameInput;
  readonly canonical: CanonicalGameState;
  readonly lobbySeats: readonly {
    readonly seatIndex: number;
    readonly playerId: string | null;
  }[];
}) {
  const mapping = computeLobbyToCanonicalMapping(params.initialInput);
  return params.canonical.players.map((player, canonIdx) => ({
    seatIndex: player.seatIndex,
    playerId:
      params.lobbySeats.find(
        (s) => s.seatIndex === (mapping[canonIdx] ?? canonIdx),
      )?.playerId ?? null,
    faction: player.faction,
    playerMat: player.playerMat,
  }));
}

async function loadGameOrThrow(
  db: PrismaClient | Prisma.TransactionClient,
  gameId: string,
): Promise<GameWithSeats> {
  const row = await db.game.findUnique({
    where: { id: gameId },
    include: gameInclude,
  });
  if (row === null)
    throw new TRPCError({ code: "NOT_FOUND", message: "Game not found" });
  return row;
}

async function loadActiveLedgerRecords(
  db: PrismaClient | Prisma.TransactionClient,
  gameId: string,
): Promise<LedgerCommandRecord[]> {
  const rows = await db.gameEvent.findMany({
    where: { gameId, rolledBack: false },
    orderBy: { seq: "asc" },
  });
  return rows.map((ev) => ({
    seq: ev.seq,
    command: ScytheCommandSchema.parse(ev.commandJson),
    undoBarrier:
      ev.undoBarrier === null ? null : UndoBarrierSchema.parse(ev.undoBarrier),
  }));
}

async function commitCommandInTx(
  tx: Prisma.TransactionClient,
  game: GameWithSeats,
  state: CanonicalGameState,
  command: ScytheCommand,
) {
  let applied: ReturnType<typeof applyCommand>;
  try {
    applied = applyCommand(state, command);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Invalid command",
    });
  }

  const nextState = applied.nextState;
  await tx.gameEvent.deleteMany({
    where: { gameId: game.id, rolledBack: true, seq: { gte: nextState.seq } },
  });
  await tx.gameEvent.create({
    data: {
      gameId: game.id,
      seq: nextState.seq,
      actorSeatIndex: command.seatIndex,
      commandType: command.type,
      commandJson: toJsonObject(command),
      deltasJson: toJsonArray(applied.deltas),
      undoBarrier: applied.undoBarrier,
      rolledBack: false,
    },
  });
  if (
    command.type === "PLACE_AUCTION_BID" &&
    state.phase === "auction" &&
    nextState.phase === "playing"
  ) {
    const remap = computeAuctionSeatRemap(state, command, nextState);
    await replaceGameSeats(
      tx,
      game.id,
      remap.map((entry) => ({
        seatIndex: entry.newSeatIndex,
        playerId:
          game.seats.find((s) => s.seatIndex === entry.oldSeatIndex)
            ?.playerId ?? null,
        faction: entry.faction,
        playerMat: entry.playerMat,
      })),
    );
  }

  const nextActiveSeats = computeActiveSeats(nextState);
  const countRes = await tx.game.updateMany({
    where: { id: game.id, version: game.version },
    data: {
      version: game.version + 1,
      status: deriveStatusFromState(nextState),
      stateSnapshotJson: toJsonObject(nextState),
      activeSeatsJson: toJsonArray(nextActiveSeats),
    },
  });
  if (countRes.count !== 1)
    throw new TRPCError({
      code: "CONFLICT",
      message: "Version mismatch; refresh game state",
    });
  return {
    updated: await loadGameOrThrow(tx, game.id),
    nextState,
    nextActiveSeats,
    deltas: applied.deltas,
    undoBarrier: applied.undoBarrier,
  };
}

async function createGameImpl(db: PrismaClient, input: CreateGameRepoInput) {
  if (input.seats.length !== input.config.playerCount) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Expected ${String(input.config.playerCount)} seats`,
    });
  }
  const seed = input.seed ?? generateSeed();
  const seatInputs = input.seats.map((seat, idx) =>
    idx === 0 && (seat.aiDifficulty === undefined || seat.aiDifficulty === null)
      ? { ...seat, displayName: input.hostDisplayName }
      : seat,
  );
  const storedConfig: StoredGameConfig = {
    ...input.config,
    matRulesVersion: 2,
    printedStructureBonuses: true,
    printedCardRules: true,
    seatInputs,
  };
  const lobbySeats = seatInputs.map((seat, idx) => {
    const aiDifficulty = seat.aiDifficulty ?? null;
    const claimed =
      aiDifficulty === null &&
      (idx === 0 || (input.startImmediately && input.config.hotseatMode));
    return {
      seatIndex: idx,
      playerId: claimed ? input.playerId : null,
      aiDifficulty,
      faction: seat.faction ?? null,
      playerMat: seat.playerMat ?? null,
    };
  });

  const shouldStart =
    input.startImmediately ||
    lobbySeats.every((s) => s.playerId !== null || s.aiDifficulty !== null);
  let canonicalState: CanonicalGameState | null = null;
  let finalSeats: readonly {
    readonly seatIndex: number;
    readonly playerId: string | null;
    readonly faction: string | null;
    readonly playerMat: string | null;
  }[] = lobbySeats.map(({ seatIndex, playerId, faction, playerMat }) => ({
    seatIndex,
    playerId,
    faction,
    playerMat,
  }));

  if (shouldStart) {
    const initialInput: CreateGameInput = {
      seed,
      config: toEngineConfig(input.config),
      seats: toSeatSpecs(seatInputs),
    };
    try {
      canonicalState = createInitialGameState(initialInput);
    } catch (error) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: error instanceof Error ? error.message : "Invalid game setup",
      });
    }
    finalSeats = buildCanonicalSeatsFromLobby({
      initialInput,
      canonical: canonicalState,
      lobbySeats,
    });
  }

  const activeSeats =
    canonicalState === null ? [] : computeActiveSeats(canonicalState);
  const created = await db.$transaction(async (tx) => {
    await upsertPlayerProfile(tx, input.playerId, input.hostDisplayName);
    return tx.game.create({
      data: {
        inviteCode: generateInviteCode(),
        status:
          canonicalState === null
            ? "LOBBY"
            : deriveStatusFromState(canonicalState),
        configJson: toJsonObject(storedConfig),
        seed,
        version: 0,
        ...(canonicalState === null
          ? {}
          : { stateSnapshotJson: toJsonObject(canonicalState) }),
        activeSeatsJson: toJsonArray(activeSeats),
        seats: {
          create: finalSeats.map((s) => ({
            seatIndex: s.seatIndex,
            playerId: s.playerId,
            faction: s.faction,
            playerMat: s.playerMat,
          })),
        },
      },
      include: gameInclude,
    });
  });

  const viewerSeat = resolveViewerSeat({
    hotseatMode: input.config.hotseatMode,
    hotseatSeatOverride: null,
    playerId: input.playerId,
    seats: created.seats,
    activeSeats,
    statePresent: canonicalState !== null,
  });
  return {
    game: toSummary(created),
    view:
      canonicalState === null
        ? null
        : projectGameState(canonicalState, viewerSeat),
    mySeat: viewerSeat,
  };
}

async function joinGameInTx(
  tx: Prisma.TransactionClient,
  input: JoinGameRepoInput,
) {
  const code = input.inviteCode.trim().toUpperCase();
  const game = await tx.game.findUnique({
    where: { inviteCode: code },
    include: gameInclude,
  });
  if (game === null)
    throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });

  const existing = game.seats.find((s) => s.playerId === input.playerId);
  if (
    existing !== undefined &&
    (input.seatIndex === undefined || input.seatIndex === existing.seatIndex)
  ) {
    return {
      updated: game,
      seatIndex: existing.seatIndex,
      canonical: parseCanonicalState(game.stateSnapshotJson),
      started: false,
    };
  }
  if (game.status === "FINISHED")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Game is already finished",
    });

  const storedConfig = StoredGameConfigSchema.parse(game.configJson);
  const prevState = parseCanonicalState(game.stateSnapshotJson);
  const targetSeat = resolveJoinTargetSeat(
    enrichSeatsWithAi(game.seats, storedConfig, prevState),
    input,
  );
  await upsertPlayerProfile(tx, input.playerId, input.displayName);

  const seatInputs = [...(storedConfig.seatInputs ?? [])];
  const prevInput = seatInputs[targetSeat.seatIndex];
  if (prevInput !== undefined)
    seatInputs[targetSeat.seatIndex] = {
      ...prevInput,
      displayName: input.displayName,
    };
  const nextConfig: StoredGameConfig = { ...storedConfig, seatInputs };
  const lobbySeats = game.seats.map((s) => ({
    seatIndex: s.seatIndex,
    playerId:
      s.seatIndex === targetSeat.seatIndex ? input.playerId : s.playerId,
    aiDifficulty: seatInputs[s.seatIndex]?.aiDifficulty ?? null,
    faction: s.faction,
    playerMat: s.playerMat,
  }));

  let canonical = prevState;
  let assignedSeat = targetSeat.seatIndex;
  let started = false;
  if (
    game.status === "LOBBY" &&
    lobbySeats.every((s) => s.playerId !== null || s.aiDifficulty !== null)
  ) {
    const initialInput: CreateGameInput = {
      seed: game.seed,
      config: toEngineConfig(nextConfig),
      seats: toSeatSpecs(seatInputs),
    };
    canonical = createInitialGameState(initialInput);
    const canonicalSeats = buildCanonicalSeatsFromLobby({
      initialInput,
      canonical,
      lobbySeats,
    });
    await replaceGameSeats(tx, game.id, canonicalSeats);
    assignedSeat =
      canonicalSeats.find((s) => s.playerId === input.playerId)?.seatIndex ??
      assignedSeat;
    started = true;
  } else {
    await tx.gameSeat.update({
      where: { id: targetSeat.id },
      data: { playerId: input.playerId },
    });
  }

  const activeSeats = canonical === null ? [] : computeActiveSeats(canonical);
  const countRes = await tx.game.updateMany({
    where: { id: game.id, version: game.version },
    data: {
      version: game.version + 1,
      status: canonical === null ? "LOBBY" : deriveStatusFromState(canonical),
      configJson: toJsonObject(nextConfig),
      ...(canonical === null
        ? {}
        : { stateSnapshotJson: toJsonObject(canonical) }),
      activeSeatsJson: toJsonArray(activeSeats),
    },
  });
  if (countRes.count !== 1)
    throw new TRPCError({
      code: "CONFLICT",
      message: "Concurrent join conflict; retry",
    });
  return {
    updated: await loadGameOrThrow(tx, game.id),
    seatIndex: assignedSeat,
    canonical,
    started,
  };
}

async function submitCommandImpl(
  db: PrismaClient,
  sseHub: GameSseHub,
  input: SubmitCommandRepoInput,
) {
  const txResult = await db.$transaction(async (tx) => {
    const game = await loadGameOrThrow(tx, input.gameId);
    if (game.version !== input.expectedVersion)
      throw new TRPCError({
        code: "CONFLICT",
        message: "Version mismatch; refresh game state",
      });
    const state = parseCanonicalState(game.stateSnapshotJson);
    if (
      state === null ||
      game.status === "LOBBY" ||
      game.status === "FINISHED"
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Game is not active",
      });
    }
    const config = StoredGameConfigSchema.parse(game.configJson);
    assertSeatAuthorization({
      hotseatMode: config.hotseatMode,
      playerCount: config.playerCount,
      seats: enrichSeatsWithAi(game.seats, config, state),
      seatIndex: input.command.seatIndex,
      playerId: input.playerId,
      hotseatSeatOverride: input.hotseatSeatOverride,
    });
    const committed = await commitCommandInTx(tx, game, state, input.command);
    return { ...committed, config };
  });

  sseHub.publish({
    type: "state_updated",
    gameId: txResult.updated.id,
    version: txResult.updated.version,
    seq: txResult.nextState.seq,
  });
  const viewerSeat = resolveViewerSeat({
    hotseatMode: txResult.config.hotseatMode,
    hotseatSeatOverride: input.hotseatSeatOverride,
    playerId: input.playerId,
    seats: txResult.updated.seats,
    activeSeats: txResult.nextActiveSeats,
    statePresent: true,
  });
  return {
    summary: toSummary(txResult.updated),
    view: projectGameState(txResult.nextState, viewerSeat),
    deltas: txResult.deltas,
    undoBarrier: txResult.undoBarrier,
  };
}

async function stepAiImpl(
  db: PrismaClient,
  sseHub: GameSseHub,
  input: StepAiRepoInput,
) {
  const txResult = await db.$transaction(async (tx) => {
    const game = await loadGameOrThrow(tx, input.gameId);
    if (game.version !== input.expectedVersion)
      throw new TRPCError({
        code: "CONFLICT",
        message: "Version mismatch; refresh game state",
      });
    const state = parseCanonicalState(game.stateSnapshotJson);
    if (state === null || game.status === "LOBBY")
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Game has not started",
      });
    if (game.status === "FINISHED")
      return {
        stepped: false,
        updated: game,
        state,
        deltas: [],
        undoBarrier: null,
      };
    const aiSeat = findActionableAiSeat(state);
    if (aiSeat === null)
      return {
        stepped: false,
        updated: game,
        state,
        deltas: [],
        undoBarrier: null,
      };
    const committed = await commitCommandInTx(
      tx,
      game,
      state,
      chooseNextAiCommand(state, aiSeat),
    );
    return {
      stepped: true,
      updated: committed.updated,
      state: committed.nextState,
      deltas: committed.deltas,
      undoBarrier: committed.undoBarrier,
    };
  });

  if (txResult.stepped) {
    sseHub.publish({
      type: "state_updated",
      gameId: txResult.updated.id,
      version: txResult.updated.version,
      seq: txResult.state.seq,
    });
  }
  return {
    stepped: txResult.stepped,
    summary: toSummary(txResult.updated),
    view: projectGameState(txResult.state, null),
    deltas: txResult.deltas,
    undoBarrier: txResult.undoBarrier,
  };
}

async function undoGameImpl(
  db: PrismaClient,
  sseHub: GameSseHub,
  input: UndoGameRepoInput,
) {
  const txResult = await db.$transaction(async (tx) => {
    const game = await loadGameOrThrow(tx, input.gameId);
    if (game.version !== input.expectedVersion)
      throw new TRPCError({
        code: "CONFLICT",
        message: "Version mismatch; refresh game state",
      });
    const state = parseCanonicalState(game.stateSnapshotJson);
    if (state === null || game.status !== "ACTIVE")
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Undo is only available during active play",
      });
    const config = StoredGameConfigSchema.parse(game.configJson);
    assertSeatAuthorization({
      hotseatMode: config.hotseatMode,
      playerCount: config.playerCount,
      seats: enrichSeatsWithAi(game.seats, config, state),
      seatIndex: input.seatIndex,
      playerId: input.playerId,
      hotseatSeatOverride: input.hotseatSeatOverride,
    });
    if (input.seatIndex !== state.turn.activeSeat)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Only the active seat can undo",
      });

    const records = await loadActiveLedgerRecords(tx, game.id);
    let targetSeq: number;
    try {
      targetSeq = computeUndoTargetSeq(state, records, input.mode);
    } catch (error) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: error instanceof Error ? error.message : "Undo blocked",
      });
    }
    const replayed = replayCommands(
      buildInitialInputFromRow(game.seed, config, game.seats),
      records,
      targetSeq,
    );
    await tx.gameEvent.updateMany({
      where: { gameId: game.id, rolledBack: false, seq: { gt: targetSeq } },
      data: { rolledBack: true },
    });
    const nextActiveSeats = computeActiveSeats(replayed);
    const countRes = await tx.game.updateMany({
      where: { id: game.id, version: input.expectedVersion },
      data: {
        version: input.expectedVersion + 1,
        status: deriveStatusFromState(replayed),
        stateSnapshotJson: toJsonObject(replayed),
        activeSeatsJson: toJsonArray(nextActiveSeats),
      },
    });
    if (countRes.count !== 1)
      throw new TRPCError({
        code: "CONFLICT",
        message: "Version mismatch; refresh game state",
      });
    return {
      updated: await loadGameOrThrow(tx, game.id),
      config,
      replayed,
      nextActiveSeats,
    };
  });

  sseHub.publish({
    type: "state_updated",
    gameId: txResult.updated.id,
    version: txResult.updated.version,
    seq: txResult.replayed.seq,
  });
  const viewerSeat = resolveViewerSeat({
    hotseatMode: txResult.config.hotseatMode,
    hotseatSeatOverride: input.hotseatSeatOverride,
    playerId: input.playerId,
    seats: txResult.updated.seats,
    activeSeats: txResult.nextActiveSeats,
    statePresent: true,
  });
  return {
    summary: toSummary(txResult.updated),
    view: projectGameState(txResult.replayed, viewerSeat),
  };
}

export function createScythePrismaRepo(
  db: PrismaClient,
  options?: { readonly sseHub?: GameSseHub },
): ScytheRepository {
  const sseHub = options?.sseHub ?? createGameSseHub();
  return {
    sseHub,
    async listGames() {
      const rows = await db.game.findMany({
        include: gameInclude,
        orderBy: { updatedAt: "desc" },
      });
      return rows.map((row) => toSummary(row));
    },
    createGame: (input: CreateGameRepoInput) => createGameImpl(db, input),
    async joinGame(input: JoinGameRepoInput) {
      const res = await db.$transaction((tx) => joinGameInTx(tx, input));
      if (res.started && res.canonical !== null) {
        sseHub.publish({
          type: "state_updated",
          gameId: res.updated.id,
          version: res.updated.version,
          seq: res.canonical.seq,
        });
      }
      return {
        game: toSummary(res.updated),
        seatIndex: res.seatIndex,
        view:
          res.canonical === null
            ? null
            : projectGameState(res.canonical, res.seatIndex),
      };
    },
    async getGame(input: GetGameRepoInput) {
      const row = await loadGameOrThrow(db, input.gameId);
      const config = StoredGameConfigSchema.parse(row.configJson);
      const state = parseCanonicalState(row.stateSnapshotJson);
      const viewerSeat = resolveViewerSeat({
        hotseatMode: config.hotseatMode,
        hotseatSeatOverride: input.hotseatSeatOverride,
        playerId: input.playerId,
        seats: row.seats,
        activeSeats: ActiveSeatsArraySchema.parse(row.activeSeatsJson),
        statePresent: state !== null,
      });
      return {
        summary: toSummary(row),
        view: state === null ? null : projectGameState(state, viewerSeat),
        mySeat: viewerSeat,
      };
    },
    submitCommand: (input: SubmitCommandRepoInput) =>
      submitCommandImpl(db, sseHub, input),
    stepAi: (input: StepAiRepoInput) => stepAiImpl(db, sseHub, input),
    undoGame: (input: UndoGameRepoInput) => undoGameImpl(db, sseHub, input),
    async getLedger({ gameId }) {
      const game = await loadGameOrThrow(db, gameId);
      const events = await db.gameEvent.findMany({
        where: { gameId },
        orderBy: { seq: "asc" },
        select: {
          seq: true,
          commandJson: true,
          rolledBack: true,
          createdAt: true,
        },
      });
      return publicHistory(
        buildInitialInputFromRow(
          game.seed,
          StoredGameConfigSchema.parse(game.configJson),
          game.seats,
        ),
        events,
      );
    },
    async getReplayState(input: GetReplayStateRepoInput) {
      const game = await loadGameOrThrow(db, input.gameId);
      if (game.status === "LOBBY")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Game has not started",
        });
      const config = StoredGameConfigSchema.parse(game.configJson);
      const records = await loadActiveLedgerRecords(db, game.id);
      const replayed = replayCommands(
        buildInitialInputFromRow(game.seed, config, game.seats),
        records,
        input.targetSeq,
      );
      const viewerSeat = resolveViewerSeat({
        hotseatMode: config.hotseatMode,
        hotseatSeatOverride: input.hotseatSeatOverride,
        playerId: input.playerId,
        seats: game.seats,
        activeSeats: ActiveSeatsArraySchema.parse(game.activeSeatsJson),
        statePresent: true,
      });
      return {
        summary: toSummary(game),
        view: projectGameState(replayed, viewerSeat),
      };
    },
  };
}
