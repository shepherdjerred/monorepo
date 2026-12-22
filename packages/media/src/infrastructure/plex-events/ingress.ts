import type { Database } from "#infrastructure/database.ts";
import { Prisma } from "#generated/prisma/client.ts";
import {
  captureWatchBindingScope,
  readWatchBinding,
} from "#automation/plex-events/binding.ts";
import {
  lockCanonicalMedia,
  lockExistingDefaultTargets,
  canonicalRootId,
} from "#infrastructure/editions/locks.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import {
  PlexWatchHintSchema,
  ObservePlexHintInputSchema,
  type PlexWatchHint,
} from "#shared/plex-events/contract.ts";

async function captureHintTarget(
  tx: Prisma.TransactionClient,
  hint: PlexWatchHint,
) {
  const bindings = await tx.plexBinding.findMany({
    where: {
      serverMachineId: hint.serverMachineId,
      sectionKey: hint.sectionId,
      ratingKey: hint.ratingKey,
    },
    select: { mediaId: true },
    take: 2,
  });
  if (bindings.length !== 1 || bindings[0] === undefined) return null;
  const mediaId = bindings[0].mediaId;
  const access = {
    serverMachineId: hint.serverMachineId,
    sectionId: hint.sectionId,
    sectionType:
      hint.mediaKind === "movie" ? ("movie" as const) : ("show" as const),
  };
  const scope = await captureWatchBindingScope(tx, mediaId, access);
  if (scope === null) return null;
  const original = await readWatchBinding(tx, scope);
  return original?.binding.ratingKey === hint.ratingKey
    ? { match: { id: mediaId, edition: "default" as const }, scope, original }
    : null;
}

export class PrismaPlexEventIngress {
  constructor(
    private readonly db: Database,
    private readonly configuration: {
      serverMachineId: string;
      permittedSections: () => Promise<{ movie: string; series: string }>;
    },
  ) {}

  async accept(raw: PlexWatchHint): Promise<void> {
    const hint = PlexWatchHintSchema.parse(raw);
    const sections = await this.configuration.permittedSections();
    const section =
      hint.mediaKind === "movie" ? sections.movie : sections.series;
    if (
      hint.serverMachineId !== this.configuration.serverMachineId ||
      hint.sectionId !== section
    )
      return;
    const bucket = Math.floor(Date.now() / 30_000);
    await serializable(this.db, async (tx) => {
      const captured = await captureHintTarget(tx, hint);
      if (captured === null) return;
      const { match, scope, original } = captured;
      await lockCanonicalMedia(tx, scope.mediaIds);
      await lockExistingDefaultTargets(tx, scope.mediaIds);
      await lockEffectiveRequests(tx, scope.mediaIds);
      await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "LibraryAsset" WHERE id IN (${Prisma.join(scope.assetIds)}) ORDER BY id FOR UPDATE`,
      );
      await tx.$queryRaw(
        Prisma.sql`SELECT "assetId","mediaId" FROM "AssetCoverage" WHERE "assetId" IN (${Prisma.join(scope.assetIds)}) ORDER BY "assetId","mediaId" FOR SHARE`,
      );
      const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
        where: { id: "singleton" },
      });
      const media = await tx.mediaItem.findUniqueOrThrow({
        where: { id: match.id },
        include: {
          parent: { include: { parent: true } },
          intents: { where: { edition: match.edition } },
        },
      });
      const target = media.intents[0];
      const root = canonicalRootId(media);
      if (
        target === undefined ||
        root === null ||
        target.editionRootId !== root ||
        target.automationEpoch !== runtime.recoveryEpoch
      )
        return;
      const current = await readWatchBinding(tx, scope);
      if (
        current === null ||
        media.kind !== hint.mediaKind ||
        current.binding.ratingKey !== original.binding.ratingKey ||
        current.binding.sectionKey !== original.binding.sectionKey ||
        current.binding.assetId !== original.binding.assetId ||
        current.binding.ratingKey !== hint.ratingKey
      )
        return;
      const payload = {
        schemaVersion: 1,
        edition: "default",
        mediaId: media.id,
        generation: target.generation,
        serverMachineId: hint.serverMachineId,
        sectionId: hint.sectionId,
        ratingKey: hint.ratingKey,
      };
      const key = `plex-hint:${snapshotHash({ ...payload, recoveryEpoch: runtime.recoveryEpoch, bucket })}`;
      const operationId = await queueOperation(tx, {
        key,
        kind: "observe_plex_hint",
        targetId: media.id,
        payload,
      });
      const operation = await tx.operation.findUniqueOrThrow({
        where: { id: operationId },
      });
      ObservePlexHintInputSchema.parse(operation.payload);
    });
  }
}
