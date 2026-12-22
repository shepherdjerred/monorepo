import { createHash } from "node:crypto";
import type { MediaActor } from "#application/auth.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import type { CredentialCipher } from "#application/security.ts";
import { ProviderIdSchema } from "#automation/providers.ts";
import type { queueOperation } from "#automation/store.ts";
import { matchRelease } from "#domain/release-parser.ts";
import {
  PublicReleaseAttributesSchema,
  PublicReleaseEvaluationSchema,
} from "#shared/api.ts";
import { MediaKindSchema } from "#shared/contract.ts";
import {
  InteractiveGrabResponseSchema,
  type InteractiveGrabRequest,
  type InteractiveGrabResponse,
} from "#shared/interactive-search/contract.ts";
import {
  ensureGrabIntent,
  resolveConcreteGrabTarget,
  type InteractiveGrabDb,
  type InteractiveGrabTx,
} from "./grab-target.ts";
import { resolveTargetMedia } from "./target.ts";

function normalizedHash(infoHash: string | null | undefined, url: string) {
  if (infoHash !== null && infoHash !== undefined && infoHash.length > 0) {
    return infoHash.toLowerCase();
  }
  return createHash("sha1").update(url).digest("hex");
}

function encryptedManualSource(
  cipher: CredentialCipher | undefined,
  input: {
    providerId: string;
    providerReleaseId: string;
    title: string;
    sizeBytes: number;
    infoHash: string;
    downloadUrl: string;
  },
): string | null {
  if (cipher === undefined) return null;
  const parsedId = ProviderIdSchema.safeParse(input.providerId);
  if (!parsedId.success) return null;
  const kind = input.downloadUrl.trim().toLowerCase().startsWith("magnet:")
    ? "magnet"
    : "torrent";
  const aad = `release:${parsedId.data}:${input.providerReleaseId}`;
  return cipher.encrypt(
    JSON.stringify({
      providerId: parsedId.data,
      providerReleaseId: input.providerReleaseId,
      title: input.title,
      sizeBytes: input.sizeBytes,
      seeders: null,
      infoHash: input.infoHash,
      detailsUrl: input.downloadUrl,
      download: { kind, value: input.downloadUrl },
    }),
    aad,
  );
}

async function ensureManualRelease(
  tx: InteractiveGrabTx,
  cipher: CredentialCipher | undefined,
  target: { id: string; kind: string; title: string; year: number | null },
  input: InteractiveGrabRequest,
): Promise<string> {
  const hash = normalizedHash(input.infoHash, input.downloadUrl);
  const providerReleaseId = `manual:${hash}`;
  const sizeBytes = input.sizeBytes ?? 0;
  const parsed = matchRelease({
    id: crypto.randomUUID(),
    providerId: input.providerId,
    title: input.title,
    sizeBytes,
    media: {
      id: target.id,
      kind: MediaKindSchema.parse(target.kind),
      title: target.title,
      year: target.year,
    },
    knownEpisodes: [],
  });
  const candidate = await tx.releaseCandidate.upsert({
    where: {
      providerId_providerReleaseId: {
        providerId: input.providerId,
        providerReleaseId,
      },
    },
    create: {
      providerId: input.providerId,
      providerReleaseId,
      title: input.title,
      mediaIds:
        parsed.attributes.mediaIds.length > 0
          ? [...parsed.attributes.mediaIds]
          : [target.id],
      searchedForMediaIds: [target.id],
      attributes: PublicReleaseAttributesSchema.parse(parsed.attributes),
      evaluation: {
        accepted: true,
        qualityRank: 0,
        score: 0,
        matchedFormats: [],
        reasons: [],
      },
      encryptedSource: encryptedManualSource(cipher, {
        providerId: input.providerId,
        providerReleaseId,
        title: input.title,
        sizeBytes,
        infoHash: hash,
        downloadUrl: input.downloadUrl,
      }),
    },
    update: {},
    select: { id: true },
  });
  return candidate.id;
}

async function lockCurrentAssets(tx: InteractiveGrabTx, mediaId: string) {
  const currentCoverage = await tx.assetCoverage.findMany({
    where: { mediaId, edition: "default", current: true },
    select: { assetId: true },
  });
  if (currentCoverage.length === 0) return;
  await tx.libraryAsset.updateMany({
    where: { id: { in: currentCoverage.map((row) => row.assetId) } },
    data: { upgradeLocked: true, version: { increment: 1 } },
  });
}

export async function runInteractiveReleaseGrab<Tx extends InteractiveGrabTx>(
  deps: {
    db: InteractiveGrabDb<Tx>;
    cipher?: CredentialCipher | undefined;
    enqueue: (
      tx: Tx,
      input: Parameters<typeof queueOperation>[1],
    ) => Promise<string>;
  },
  actor: MediaActor,
  mediaId: string,
  input: InteractiveGrabRequest,
): Promise<InteractiveGrabResponse> {
  requireOwner(actor);
  const resolved = await resolveTargetMedia(deps.db, mediaId, input);
  const target = await resolveConcreteGrabTarget(deps.db, resolved);
  const existing =
    input.candidateId === undefined
      ? null
      : await deps.db.releaseCandidate.findUnique({
          where: { id: input.candidateId },
        });
  if (existing !== null && !input.force) {
    const parsedEval = PublicReleaseEvaluationSchema.safeParse(
      existing.evaluation,
    );
    if (parsedEval.success && !parsedEval.data.accepted) {
      throw new MediaError(
        "release_rejected",
        "This release was rejected by quality rules. Pass force: true to grab anyway.",
        422,
      );
    }
  }
  return deps.db.$transaction(async (tx) => {
    const releaseId =
      existing?.id ??
      (await ensureManualRelease(tx, deps.cipher, target, input));
    const intent = await ensureGrabIntent(tx, target, input.lockUpgrade);
    if (input.lockUpgrade) await lockCurrentAssets(tx, target.id);
    await tx.mediaItem.update({
      where: { id: target.id },
      data: { version: { increment: 1 } },
    });
    const operationId = await deps.enqueue(tx, {
      key: `manual-grab:${target.id}:${releaseId}:${String(intent.generation)}`,
      kind: "reconcile_media",
      targetId: target.id,
      userId: actor.id,
      payload: {
        mediaId: target.id,
        generation: intent.generation,
        releaseId,
        manualGrab: true,
        force: input.force,
        lockUpgrade: input.lockUpgrade,
      },
    });
    await tx.applicationEvent.create({
      data: {
        mediaId: target.id,
        actorId: actor.id,
        kind: "media_manual_grab",
        payload: {
          operationId,
          releaseId,
          providerId: input.providerId,
          title: input.title,
          force: input.force,
          lockUpgrade: input.lockUpgrade,
        },
      },
    });
    return InteractiveGrabResponseSchema.parse({
      ok: true,
      operationId,
      upgradeLocked: intent.upgradeLocked,
    });
  });
}
