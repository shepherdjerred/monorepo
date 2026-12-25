import type { MediaIntent, Prisma } from "#generated/prisma/client.ts";
import type { DefaultEditionScope } from "#shared/editions/scope.ts";
import { assertDefaultEdition, defaultScope } from "#shared/editions/scope.ts";

const targetMedia = {
  media: { select: { version: true } },
} satisfies Prisma.MediaIntentInclude;

export type EditionTarget = MediaIntent & {
  scope: DefaultEditionScope;
  rootMediaId: string | null;
  lineage: "resolved" | "unresolved";
  mediaVersion: number;
  targetVersion: number;
};

export function targetWhere(scope: DefaultEditionScope) {
  assertDefaultEdition(scope.edition);
  return { mediaId_edition: scope };
}

export async function findDefaultTarget(
  tx: Prisma.TransactionClient,
  scope: DefaultEditionScope,
): Promise<EditionTarget | null> {
  const row = await tx.mediaIntent.findUnique({
    where: targetWhere(scope),
    include: targetMedia,
  });
  return row === null ? null : editionTarget(row, scope);
}

/** Reads every requested default target at once; an absent target is absent from the map. */
export async function findDefaultTargets(
  tx: Prisma.TransactionClient,
  mediaIds: readonly string[],
): Promise<Map<string, EditionTarget>> {
  const rows = await tx.mediaIntent.findMany({
    where: { mediaId: { in: [...mediaIds] }, edition: "default" },
    include: targetMedia,
  });
  return new Map(
    rows.map((row) => [
      row.mediaId,
      editionTarget(row, defaultScope(row.mediaId)),
    ]),
  );
}

function editionTarget(
  row: Prisma.MediaIntentGetPayload<{ include: typeof targetMedia }>,
  scope: DefaultEditionScope,
): EditionTarget {
  const { media, ...target } = row;
  return {
    ...target,
    scope,
    rootMediaId: row.editionRootId,
    lineage: row.editionRootId === null ? "unresolved" : "resolved",
    mediaVersion: media.version,
    targetVersion: row.version,
  };
}

export async function readDefaultTarget(
  tx: Prisma.TransactionClient,
  scope: DefaultEditionScope,
): Promise<EditionTarget> {
  return requireDefaultTarget(await findDefaultTarget(tx, scope));
}

export function requireDefaultTarget(
  target: EditionTarget | null | undefined,
): EditionTarget {
  if (target == null)
    throw new Error("Expected default media target is missing");
  return target;
}
