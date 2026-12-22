import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";

const LIMIT = 1000;
const ExternalGuidSchema = z.object({
  plexGuid: z.string().min(1).optional(),
  plexRatingKey: z.string().min(1).optional(),
  plexShowRatingKey: z.string().min(1).optional(),
  plexShowGuid: z.string().min(1).optional(),
});

function resolveCollectionMember(
  row: {
    mediaId: string;
    media: {
      kind: string;
      externalIds: Prisma.JsonValue;
      parent: {
        externalIds: Prisma.JsonValue;
        parent: { externalIds: Prisma.JsonValue } | null;
      } | null;
    };
  },
  binding: { sectionKey: string; ratingKey: string } | undefined,
  sectionId: string,
): { ratingKey: string; guid: string } | null {
  if (binding === undefined || binding.sectionKey !== sectionId) return null;
  const itemExt = ExternalGuidSchema.parse(row.media.externalIds);
  if (row.media.kind === "movie") {
    return itemExt.plexGuid === undefined
      ? null
      : { ratingKey: binding.ratingKey, guid: itemExt.plexGuid };
  }
  const showExt = ExternalGuidSchema.parse(
    row.media.parent?.parent?.externalIds ??
      row.media.parent?.externalIds ??
      {},
  );
  const ratingKey = showExt.plexRatingKey ?? itemExt.plexShowRatingKey;
  const guid = showExt.plexGuid ?? itemExt.plexShowGuid;
  return ratingKey === undefined || guid === undefined
    ? null
    : { ratingKey, guid };
}

export async function desiredCollectionMembers(
  tx: Prisma.TransactionClient,
  access: PlexAccess,
  epoch: number,
) {
  const decisions = await tx.retentionDecision.findMany({
    where: {
      state: { in: ["warning_pending", "grace_period"] },
      media: { kind: access.sectionType === "movie" ? "movie" : "episode" },
      target: { automationEpoch: epoch, availability: "available" },
    },
    orderBy: { id: "asc" },
    take: LIMIT + 1,
    select: {
      id: true,
      mediaId: true,
      generation: true,
      target: { select: { generation: true } },
      media: {
        select: {
          kind: true,
          externalIds: true,
          parent: {
            select: {
              externalIds: true,
              parent: { select: { externalIds: true } },
            },
          },
        },
      },
    },
  });
  if (decisions.length > LIMIT) return null;
  const current = decisions.filter(
    (row) => row.generation === row.target.generation,
  );
  if (current.length === 0) return [];
  const bindings = await findPlexBindingsForMediaIds(
    tx,
    current.map((row) => row.mediaId),
    access.serverMachineId,
  );
  const bindingByMedia = new Map(
    bindings.map((binding) => [binding.mediaId, binding]),
  );
  const members = new Map<string, { ratingKey: string; guid: string }>();
  for (const row of current) {
    const member = resolveCollectionMember(
      row,
      bindingByMedia.get(row.mediaId),
      access.sectionId,
    );
    if (member === null) return null;
    const prior = members.get(member.ratingKey);
    if (prior !== undefined && prior.guid !== member.guid) return null;
    members.set(member.ratingKey, member);
  }
  return [...members.values()];
}
