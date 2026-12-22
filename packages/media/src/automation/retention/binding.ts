import { Prisma, type PlexBinding } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import {
  captureWatchBindingScope,
  readWatchBinding,
  type WatchBindingScope,
  type WatchBinding,
} from "#automation/plex-events/binding.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

export type BoundMediaCohort = {
  mediaIds: string[];
  scopes: WatchBindingScope[];
  original: WatchBinding[];
  access: PlexAccess[];
};

function boundSectionType(kind: string): "movie" | "show" {
  if (kind !== "movie" && kind !== "episode")
    throw new PlexBindingProtection("scope_changed");
  return kind === "movie" ? "movie" : "show";
}

/** Expand physical asset coverage and capture current PlexBindings before locking. */
export async function prepareBoundMediaCohort(
  context: Pick<MediaAutomationContext, "db" | "plexAccess">,
  mediaIds: readonly string[],
): Promise<BoundMediaCohort> {
  const pending = new Set(mediaIds);
  const scopes = new Map<string, WatchBindingScope>();
  const original = new Map<string, WatchBinding>();
  const access = new Map<"movie" | "show", PlexAccess>();
  for (const mediaId of pending) {
    if (pending.size > 10_000) throw new PlexBindingProtection("scope_changed");
    const media = await context.db.mediaItem.findUniqueOrThrow({
      where: { id: mediaId },
      select: { kind: true },
    });
    const kind = boundSectionType(media.kind);
    let configured = access.get(kind);
    if (configured === undefined) {
      configured = await context.plexAccess(kind);
      access.set(kind, configured);
    }
    const scope = await captureWatchBindingScope(
      context.db,
      mediaId,
      configured,
    );
    if (scope === null)
      throw new PlexBindingProtection("reconciliation_required");
    const binding = await readWatchBinding(context.db, scope);
    if (binding === null) throw new PlexBindingProtection("missing_binding");
    scopes.set(mediaId, scope);
    original.set(mediaId, binding);
    for (const id of scope.mediaIds) pending.add(id);
  }
  const ids = [...pending].sort();
  return {
    mediaIds: ids,
    scopes: ids.map((id) => {
      const scope = scopes.get(id);
      if (scope === undefined) throw new Error("Bound cohort omitted a scope");
      return scope;
    }),
    original: ids.map((id) => {
      const binding = original.get(id);
      if (binding === undefined)
        throw new Error("Bound cohort omitted its binding");
      return binding;
    }),
    access: [...access.values()].sort((a, b) =>
      a.sectionType.localeCompare(b.sectionType),
    ),
  };
}

function bindingMatches(left: PlexBinding, right: PlexBinding): boolean {
  return (
    left.ratingKey === right.ratingKey &&
    left.sectionKey === right.sectionKey &&
    left.assetId === right.assetId &&
    left.filePath === right.filePath
  );
}

/** Revalidate current PlexBindings inside the locking transaction. */
export async function assertBoundMediaCohort(
  tx: Prisma.TransactionClient,
  prepared: BoundMediaCohort,
) {
  const bindings: WatchBinding[] = [];
  for (const [index, scope] of prepared.scopes.entries()) {
    const current = await readWatchBinding(tx, scope);
    const original = prepared.original[index];
    if (
      current === null ||
      original === undefined ||
      current.quarantined !== original.quarantined ||
      !bindingMatches(current.binding, original.binding)
    )
      throw new PlexBindingProtection("binding_changed");
    bindings.push(current);
  }
  return { members: bindings };
}

/** Read current WatchState directly for a bound media item and user. */
export async function boundRequesterWatch(
  tx: Prisma.TransactionClient,
  mediaId: string,
  userId: string,
) {
  const state = await tx.watchState.findUnique({
    where: {
      userId_mediaId_edition: { userId, mediaId, edition: "default" },
    },
  });
  if (state === null) return null;
  return {
    userId: state.userId,
    watched: state.watched,
    observedAt: state.observedAt.toISOString(),
  };
}

/** Lock assets, coverage, and watch fences in canonical order. */
export async function lockBoundCohortRows(
  tx: Prisma.TransactionClient,
  cohort: BoundMediaCohort,
) {
  const assets = [
    ...new Set(cohort.scopes.flatMap((scope) => scope.assetIds)),
  ].sort();
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM "LibraryAsset" WHERE id IN (${Prisma.join(assets)}) ORDER BY id FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT "assetId","mediaId" FROM "AssetCoverage" WHERE "assetId" IN (${Prisma.join(assets)}) ORDER BY "assetId","mediaId" FOR SHARE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT "mediaId" FROM "WatchObservationFence" WHERE "mediaId" IN (${Prisma.join(cohort.mediaIds)}) AND edition='default' ORDER BY "mediaId" FOR SHARE`,
  );
}
