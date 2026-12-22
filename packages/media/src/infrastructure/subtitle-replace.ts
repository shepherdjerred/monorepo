import type { MediaActor } from "#application/auth.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import { queueOperation } from "#automation/store.ts";
import { currentSubtitleWork } from "#automation/subtitles/authority.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  ReplaceSubtitleRequestSchema,
  ReplaceSubtitleResponseSchema,
  type ReplaceSubtitleRequest,
  type ReplaceSubtitleResponse,
} from "#shared/subtitles/replace.ts";

function replacementPayload(
  assetId: string,
  targetAuthority: string,
  input: ReplaceSubtitleRequest,
) {
  return {
    assetId,
    language: input.language,
    forced: input.forced,
    targetAuthority,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.candidateId === undefined
      ? {}
      : { candidateId: input.candidateId }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  };
}

async function existingReplacement(
  tx: Prisma.TransactionClient,
  idempotencyKey: string | undefined,
  assetId: string,
): Promise<string | null> {
  if (idempotencyKey === undefined) return null;
  const existing = await tx.operation.findUnique({
    where: { idempotencyKey },
    select: { id: true, kind: true, targetId: true },
  });
  if (existing === null) return null;
  if (existing.kind !== "acquire_subtitles" || existing.targetId !== assetId)
    throw new MediaError(
      "idempotency_conflict",
      "Idempotency key belongs to another operation",
      409,
    );
  return existing.id;
}

/**
 * Atomically marks active sidecar subtitles for `(assetId, language, forced)` as
 * `replaced` and enqueues a fresh `acquire_subtitles` outbox command.
 */
export async function replaceMediaSubtitle(
  db: Database,
  actor: MediaActor,
  options: {
    mediaId: string;
    request: ReplaceSubtitleRequest;
    idempotencyKey?: string;
  },
): Promise<ReplaceSubtitleResponse> {
  requireOwner(actor);
  const { mediaId, idempotencyKey } = options;
  const input = ReplaceSubtitleRequestSchema.parse(options.request);

  return db.$transaction(async (tx) => {
    const coverage = await tx.assetCoverage.findFirst({
      where: {
        mediaId,
        current: true,
        edition: "default",
        asset: { owned: true, state: "published" },
      },
      select: { assetId: true },
      orderBy: { assetId: "asc" },
    });
    if (coverage === null)
      throw new MediaError(
        "media_asset_not_found",
        "No published owned library asset found for this media item",
        404,
      );

    const { assetId } = coverage;
    await tx.$queryRaw`SELECT id FROM "LibraryAsset" WHERE id = ${assetId} FOR UPDATE`;

    const existingId = await existingReplacement(tx, idempotencyKey, assetId);
    if (existingId !== null)
      return ReplaceSubtitleResponseSchema.parse({
        ok: true,
        mediaId,
        assetId,
        language: input.language,
        forced: input.forced,
        supersededCount: 0,
        operationId: existingId,
        enqueued: true,
      });

    const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    if (runtime.mode !== "active")
      throw new MediaError(
        "runtime_protected",
        "Subtitle replacement requires an active library runtime",
        409,
      );

    const superseded = await tx.subtitleAsset.updateMany({
      where: {
        assetId,
        language: input.language,
        forced: input.forced,
        storageKind: "sidecar",
        state: { in: ["validated", "installed"] },
      },
      data: { state: "replaced", version: { increment: 1 } },
    });

    const work = await currentSubtitleWork(tx, assetId, runtime.recoveryEpoch);
    const payload = replacementPayload(assetId, work.authority, input);
    const operationId = await queueOperation(tx, {
      key:
        idempotencyKey ??
        `subtitle-replace:${assetId}:${input.language}:${String(input.forced)}:${crypto.randomUUID()}`,
      kind: "acquire_subtitles",
      targetId: assetId,
      userId: actor.id,
      payload,
    });

    await tx.applicationEvent.create({
      data: {
        actorId: actor.id,
        mediaId,
        kind: "subtitle_replacement_requested",
        payload: { ...payload, supersededCount: superseded.count, operationId },
      },
    });

    return ReplaceSubtitleResponseSchema.parse({
      ok: true,
      mediaId,
      assetId,
      language: input.language,
      forced: input.forced,
      supersededCount: superseded.count,
      operationId,
      enqueued: true,
    });
  });
}
