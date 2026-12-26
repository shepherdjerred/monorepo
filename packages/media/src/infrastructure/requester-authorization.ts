import { Prisma, type PlexIdentityMapping } from "#generated/prisma/client.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";

export const REQUESTER_ACCESS_MAX_AGE_MS = 300_000;
/** The file worker cannot ask Plex again, and a large import takes many minutes. */
export const RECORDED_ACCESS_MAX_AGE_MS = 3_600_000;

type RequesterScope = {
  kind: "movie" | "series" | "season" | "episode";
  serverMachineId?: string;
  sectionId?: string;
  maximumAgeMs?: number;
};

/** One actor and target profile, share-locked and read in the caller's transaction. */
export type LockedRequester = {
  currentActor: MediaActor;
  targetUserId: string;
  mapping: PlexIdentityMapping | null;
};

/** Caller locks media, effective claims and runtime first; identities stay stable through commit. */
export async function authorizeRequester(
  db: Prisma.TransactionClient,
  actor: MediaActor,
  targetUserId: string,
  settings: RequesterScope,
): Promise<MediaActor> {
  return requireRequesterAccess(
    await lockRequester(db, actor, targetUserId),
    settings,
  );
}

/** The result is only valid inside this transaction, whose SHARE locks keep every row it holds unchanged. */
export async function lockRequester(
  db: Prisma.TransactionClient,
  actor: MediaActor,
  targetUserId: string,
): Promise<LockedRequester> {
  const { currentActor, lockedMappings } = await lockUnrestrictedRequesters(
    db,
    actor.id,
    targetUserId,
  );
  if (targetUserId !== actor.id && currentActor.role !== "owner")
    throw new MediaError(
      "owner_required",
      "Only the owner can request for another profile",
      403,
    );
  // FOR SHARE cannot lock an absent row, so a mapping committed since then stays missing here.
  const mapping = lockedMappings.has(targetUserId)
    ? await db.plexIdentityMapping.findUnique({
        where: { userId: targetUserId },
      })
    : null;
  return { currentActor, targetUserId, mapping };
}

function verifiedWithin(
  verifiedAt: Date | null,
  maximumAgeMs = REQUESTER_ACCESS_MAX_AGE_MS,
): boolean {
  if (verifiedAt === null) return false;
  const age = Date.now() - verifiedAt.getTime();
  return age >= 0 && age <= maximumAgeMs;
}

/** Call once per media item: the library and the age of the evidence are both checked here. */
export function requireRequesterAccess(
  requester: LockedRequester,
  settings: RequesterScope,
): MediaActor {
  const { currentActor, targetUserId, mapping } = requester;
  const personal = targetUserId === currentActor.id;
  if (settings.serverMachineId === undefined)
    throw new MediaError(
      "plex_scope_unconfigured",
      "Plex authorization is not configured",
      503,
    );
  if (
    mapping?.serverMachineId !== settings.serverMachineId ||
    !verifiedWithin(mapping.verifiedAt, settings.maximumAgeMs) ||
    (personal && mapping.plexRestricted) ||
    !mapping.permittedMediaKinds.includes(
      settings.kind === "movie" ? "movie" : "series",
    ) ||
    mapping.permittedSectionIds.length === 0 ||
    (settings.sectionId !== undefined &&
      !mapping.permittedSectionIds.includes(settings.sectionId)) ||
    (!personal && (mapping.kind !== "managed" || mapping.homeUserId === null))
  )
    throw new MediaError(
      "plex_library_access_required",
      "Refresh this profile's permitted Plex library access before requesting",
      403,
    );
  return currentActor;
}

async function lockUnrestrictedRequesters(
  db: Prisma.TransactionClient,
  actorId: string,
  targetUserId: string,
): Promise<{ currentActor: MediaActor; lockedMappings: Set<string> }> {
  const ids = [...new Set([actorId, targetUserId])].sort();
  await db.$queryRaw(
    Prisma.sql`SELECT id FROM "MediaUser" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`,
  );
  const mappings = await db.$queryRaw<{ userId: string }[]>(
    Prisma.sql`SELECT "userId" FROM "PlexIdentityMapping" WHERE "userId" IN (${Prisma.join(ids)}) ORDER BY "userId" FOR SHARE`,
  );
  const currentActor = await db.mediaUser.findUnique({
    where: { id: actorId },
  });
  if (currentActor === null)
    throw new MediaError("unauthenticated", "Sign in again", 401);
  const requester = await db.mediaUser.findUniqueOrThrow({
    where: { id: targetUserId },
  });
  if (currentActor.restricted || requester.restricted)
    throw new MediaError(
      "requests_restricted",
      "This profile cannot create requests",
      403,
    );
  return {
    currentActor,
    lockedMappings: new Set(mappings.map((row) => row.userId)),
  };
}
