import {
  GameResultSchema,
  type GameResult,
} from "@scout-for-lol/domain/artifacts/game-result.ts";
import { admitMatchEvidence } from "#src/evidence/admission.ts";
import { claimClashClientProcessing } from "#src/league/clash/identity.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
  type ScoutUserId,
} from "@scout-for-lol/domain/identity/brands.ts";
import type { ScoutClientObservation } from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import {
  discordIdOfAccount,
  playersLinkedTo,
} from "#src/database/identity/account.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { isScoutClientEvidenceLive } from "./access/policy.ts";
import { projectResultEvidence } from "#src/evidence/result-projection.ts";
import {
  localResultCompletionTime,
  parseLocalGameResult,
} from "./canonical/local-result.ts";
import { postGameDeliveryMode } from "./dispatch-policy.ts";
import { resolveResultEvidence } from "#src/evidence/results.ts";
import { parseEndOfGameResult } from "./canonical/end-of-game-result.ts";
import { z } from "zod";
import { isArenaClientPayload } from "./canonical/unsupported-mode.ts";

const NORMALIZER_VERSION = 1;

/**
 * `unsupported_mode` is terminal: Riot publishes the results of that mode
 * (Arena), so the client's observation is complete without a projection.
 */
export type ClientProjectionOutcome =
  | "projected"
  | "skipped"
  | "unsupported_mode";

/** Projection only: never dispatch settlement, progression or notifications here. */
export async function projectClientGameResult(
  observation: ScoutClientObservation,
): Promise<ClientProjectionOutcome> {
  if (!(await isScoutClientEvidenceLive())) return "skipped";
  if (
    observation.kind !== "post_game" ||
    observation.localPuuid === undefined ||
    observation.platformId === undefined ||
    observation.gameId === undefined
  )
    return "skipped";
  if (isArenaClientPayload(observation.payload)) return "unsupported_mode";
  const matchId = RiotMatchIdSchema.safeParse(
    `${observation.platformId.toUpperCase()}_${observation.gameId}`,
  );
  if (!matchId.success) return "skipped";
  let result = parseLocalGameResult(
    matchId.data,
    observation.payload,
    observation.localPuuid,
    observation.observationId,
  );
  const received = await prisma.scoutClientObservation.findUniqueOrThrow({
    where: { observationId: observation.observationId },
    select: { receivedAt: true, deviceId: true },
  });
  if (result === null) {
    const context = await prisma.scoutClientObservation.findFirst({
      where: {
        deviceId: received.deviceId,
        gameId: observation.gameId,
        platformId: { equals: observation.platformId, mode: "insensitive" },
        kind: "gameflow",
        disposition: "ACCEPTED",
        capturedAt: { lte: new Date(observation.capturedAt) },
      },
      orderBy: [{ capturedAt: "desc" }, { observationId: "asc" }],
      select: { payload: true },
    });
    const envelope = z
      .object({ data: z.unknown() })
      .safeParse(context?.payload);
    // An Arena end-of-game block may state no queue; only the gameflow does.
    if (envelope.success && isArenaClientPayload(envelope.data.data))
      return "unsupported_mode";
    result = parseEndOfGameResult({
      matchId: matchId.data,
      payload: observation.payload,
      context: envelope.success ? envelope.data.data : null,
      observer: observation.localPuuid,
      sourceId: observation.observationId,
    });
  }
  if (result === null) return "skipped";
  const completedAt = localResultCompletionTime(observation.payload, result);
  if (completedAt === null) return "skipped";
  const discoveredAt = received.receivedAt;
  const deliveryMode = postGameDeliveryMode(
    observation,
    completedAt,
    discoveredAt,
  );
  if (deliveryMode === null) return "skipped";
  // A Clash game whose Riot alias won the processing claim stays evidence
  // only: without an admission, history recovery never reports it twice.
  const owns = await claimClashClientProcessing({
    platform: observation.platformId,
    gameId: observation.gameId,
    queueId: result.queueId,
    participants: result.participants,
    startAt: new Date(
      result.gameCreation ?? completedAt - result.durationSeconds * 1000,
    ),
  });
  if (owns)
    await admitMatchEvidence({
      matchId: matchId.data,
      completedAt,
      discoveredAt,
      historical: deliveryMode === "silent-backfill",
    });
  await prisma.scoutClientGameResult.upsert({
    where: { observationId: observation.observationId },
    create: {
      observationId: observation.observationId,
      riotMatchId: result.matchId,
      observerPuuid: observation.localPuuid,
      result,
      normalizerVersion: NORMALIZER_VERSION,
      capturedAt: new Date(observation.capturedAt),
    },
    update: { result, normalizerVersion: NORMALIZER_VERSION },
  });
  await projectResultEvidence(result, new Date(observation.capturedAt));
  return "projected";
}

/** Only the caller's registered accounts can reveal their recovered results. */
export async function readClientGameResults(
  ownerId: ScoutUserId,
  limit: number,
): Promise<{
  results: GameResult[];
  conflicts: { matchId: RiotMatchId; sourceIds: string[] }[];
}> {
  if (!(await isScoutClientEvidenceLive()))
    return { results: [], conflicts: [] };
  const accounts = await unscopedPrisma.account.findMany({
    where: {
      player: playersLinkedTo(await discordIdOfAccount(prisma, ownerId)),
    },
    distinct: ["puuid"],
    select: { puuid: true },
  });
  const where = {
    observerPuuid: { in: accounts.map((account) => account.puuid) },
    observation: { device: { ownerId }, disposition: "ACCEPTED" as const },
  };
  const selected = await prisma.scoutClientGameResult.groupBy({
    by: ["riotMatchId"],
    where,
    _max: { capturedAt: true },
    orderBy: [{ _max: { capturedAt: "desc" } }, { riotMatchId: "asc" }],
    take: limit,
  });
  // Page games, then load all their evidence. A row limit can hide a conflict.
  const rows = await prisma.scoutClientGameResult.findMany({
    where: {
      ...where,
      riotMatchId: { in: selected.map((game) => game.riotMatchId) },
    },
    orderBy: [{ capturedAt: "desc" }, { observationId: "asc" }],
  });
  const games = new Map<string, GameResult[]>();
  const authorizedPuuids = new Set<string>(
    accounts.map((account) => account.puuid),
  );
  for (const row of rows) {
    const result = GameResultSchema.parse(row.result);
    const candidates = games.get(result.matchId) ?? [];
    candidates.push(result);
    games.set(result.matchId, candidates);
  }
  const resolutions = await Promise.all(
    [...games.values()].map(async (candidates) => {
      const first = candidates[0];
      if (first === undefined) throw new Error("Result group has no evidence");
      const resolved = await resolveResultEvidence(first.matchId, candidates);
      const result =
        resolved.kind === "available" &&
        resolved.value.participants.some(
          (player) =>
            player.identity.kind === "riot" &&
            authorizedPuuids.has(player.identity.puuid),
        )
          ? resolved.value
          : null;
      return {
        result,
        matchId: first.matchId,
        sourceIds: candidates.map((candidate) => candidate.sourceId),
      };
    }),
  );
  return {
    results: resolutions.flatMap((resolution) =>
      resolution.result === null ? [] : [resolution.result],
    ),
    conflicts: resolutions.flatMap((resolution) =>
      resolution.result === null
        ? [{ matchId: resolution.matchId, sourceIds: resolution.sourceIds }]
        : [],
    ),
  };
}
