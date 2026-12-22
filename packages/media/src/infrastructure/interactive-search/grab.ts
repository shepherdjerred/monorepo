import { createHash } from "node:crypto";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import type { CredentialCipher } from "#application/security.ts";
import { ProviderIdSchema } from "#automation/providers.ts";
import type { queueOperation } from "#automation/store.ts";
import { matchRelease } from "#domain/release-parser.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import {
  PublicReleaseAttributesSchema,
  PublicReleaseEvaluationSchema,
} from "#shared/api.ts";
import { MediaKindSchema } from "#shared/contract.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import {
  InteractiveGrabResponseSchema,
  type InteractiveGrabRequest,
  type InteractiveGrabResponse,
} from "#shared/interactive-search/contract.ts";
import { resolveTargetMedia } from "./target.ts";

type GrabMediaRow = {
  id: string;
  kind: string;
  title: string;
  year: number | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  parent: {
    id: string;
    kind: string;
    parent: { id: string; kind: string } | null;
  } | null;
};

export type InteractiveGrabTx = {
  releaseCandidate: {
    upsert: (args: {
      where: {
        providerId_providerReleaseId: {
          providerId: string;
          providerReleaseId: string;
        };
      };
      create: Prisma.ReleaseCandidateCreateInput;
      update: Record<string, never>;
      select: { id: true };
    }) => PromiseLike<{ id: string }>;
  };
  mediaIntent: {
    findUnique: (args: {
      where: ReturnType<typeof targetWhere>;
      select: { upgradeLocked: true };
    }) => PromiseLike<{ upgradeLocked: boolean } | null>;
    upsert: (args: {
      where: ReturnType<typeof targetWhere>;
      create: Prisma.MediaIntentUncheckedCreateInput;
      update: Prisma.MediaIntentUncheckedUpdateInput;
      select: { generation: true; upgradeLocked: true };
    }) => PromiseLike<{ generation: number; upgradeLocked: boolean }>;
  };
  assetCoverage: {
    findMany: (args: {
      where: { mediaId: string; edition: "default"; current: true };
      select: { assetId: true };
    }) => PromiseLike<{ assetId: string }[]>;
  };
  libraryAsset: {
    updateMany: (args: {
      where: { id: { in: string[] } };
      data: { upgradeLocked: true; version: { increment: 1 } };
    }) => PromiseLike<unknown>;
  };
  mediaItem: {
    update: (args: {
      where: { id: string };
      data: { version: { increment: 1 } };
    }) => PromiseLike<unknown>;
  };
  applicationEvent: {
    create: (args: {
      data: Prisma.ApplicationEventUncheckedCreateInput;
    }) => PromiseLike<unknown>;
  };
};

export type InteractiveGrabDb<Tx extends InteractiveGrabTx> = {
  mediaItem: {
    findUnique: (args: {
      where: { id: string };
      include: { parent: { include: { parent: true } } };
    }) => PromiseLike<GrabMediaRow | null>;
    findFirst: (args: {
      where: Prisma.MediaItemWhereInput;
      include: { parent: { include: { parent: true } } };
    }) => PromiseLike<GrabMediaRow | null>;
  };
  releaseCandidate: {
    findUnique: (args: {
      where: { id: string };
    }) => PromiseLike<{ id: string; evaluation: unknown } | null>;
  };
  $transaction: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
};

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
  const target = await resolveTargetMedia(deps.db, mediaId, input);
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
    const existingIntent = await tx.mediaIntent.findUnique({
      where: targetWhere(defaultScope(target.id)),
      select: { upgradeLocked: true },
    });
    const nextUpgradeLocked =
      input.lockUpgrade || existingIntent?.upgradeLocked === true;
    const intent = await tx.mediaIntent.upsert({
      where: targetWhere(defaultScope(target.id)),
      create: {
        mediaId: target.id,
        desiredPresence: true,
        monitoring: true,
        upgradeLocked: nextUpgradeLocked,
        generation: 1,
        version: 1,
      },
      update: {
        desiredPresence: true,
        monitoring: true,
        ...(input.lockUpgrade ? { upgradeLocked: true } : {}),
        generation: { increment: 1 },
        version: { increment: 1 },
      },
      select: { generation: true, upgradeLocked: true },
    });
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
        downloadUrl: input.downloadUrl,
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
