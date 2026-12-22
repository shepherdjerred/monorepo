import nodePath from "node:path";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import {
  newLibraryPath,
  type NamingItem,
} from "#automation/files/library-path.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import type { FileContext } from "#automation/files/types.ts";

/** Computes the library-relative path, incorporating a movie's optional Plex edition label. */
export async function resolveInspectionLibraryPath(input: {
  context: FileContext;
  kind: "movies" | "tv";
  media: readonly NamingItem[];
  mediaIds: readonly string[];
  sourceFilename: string;
  previous: { path: string } | null;
}): Promise<string> {
  if (input.previous !== null) {
    return nodePath.relative(
      input.context.roots[input.kind].library,
      workerFilePath(input.context, input.previous.path),
    );
  }
  const items = input.media.filter((item) => input.mediaIds.includes(item.id));
  const first = items[0];
  let plexEditionLabel: string | null = null;
  if (first !== undefined && input.kind === "movies" && items.length === 1) {
    const intent = await input.context.db.mediaIntent.findUnique({
      where: targetWhere(defaultScope(first.id)),
      select: { plexEditionLabel: true },
    });
    plexEditionLabel = intent?.plexEditionLabel ?? null;
  }
  return newLibraryPath(items, input.sourceFilename, { plexEditionLabel });
}

/** Reads the target intent's variant, Plex edition label, and upgrade lock for a newly published asset. */
export async function readAssetVariantMetadata(
  tx: Prisma.TransactionClient | Database,
  mediaIds: readonly string[],
): Promise<{
  variant: string | null;
  plexEditionLabel: string | null;
  upgradeLocked: boolean;
}> {
  const primaryId = mediaIds[0];
  if (primaryId === undefined) {
    return { variant: null, plexEditionLabel: null, upgradeLocked: false };
  }
  const intent = await tx.mediaIntent.findUnique({
    where: targetWhere(defaultScope(primaryId)),
    select: { variant: true, plexEditionLabel: true, upgradeLocked: true },
  });
  return {
    variant: intent?.variant ?? null,
    plexEditionLabel: intent?.plexEditionLabel ?? null,
    upgradeLocked: intent?.upgradeLocked ?? false,
  };
}
