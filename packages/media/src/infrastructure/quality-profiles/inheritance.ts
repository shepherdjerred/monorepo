import type {
  MediaItem,
  Prisma,
  QualityProfile,
} from "#generated/prisma/client.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";

const inheritedProfile = { id: true, replacedByProfileId: true } as const;
const inheritanceSource = {
  kind: true,
  intents: {
    where: { edition: "default" },
    select: { profile: { select: inheritedProfile } },
  },
} satisfies Prisma.MediaItemSelect;

export async function resolveDefaultRequestQualityProfile(
  tx: Prisma.TransactionClient,
  media: Pick<MediaItem, "id" | "kind">,
  assignedProfileId: string | null,
): Promise<string | null> {
  if (assignedProfileId !== null) return assignedProfileId;
  if (media.kind === "movie" || media.kind === "series")
    return readDefaultQualityProfile(tx, media.kind);
  const profiles = await readTvQualityProfileFallbacks(tx, [media.id]);
  const profileId = profiles.get(media.id);
  if (profileId === undefined) throw new Error("Locked TV target is missing");
  return profileId;
}

/** Resolve a fallback for each unassigned TV target after locking canonical ancestry. */
export async function readTvQualityProfileFallbacks(
  tx: Prisma.TransactionClient,
  mediaIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  if (mediaIds.length === 0) return new Map();
  const items = await tx.mediaItem.findMany({
    where: { id: { in: [...mediaIds] } },
    select: {
      id: true,
      kind: true,
      parent: {
        select: {
          ...inheritanceSource,
          parent: { select: inheritanceSource },
        },
      },
    },
  });
  const assignments = items.map(({ id, kind, parent }) => {
    const season =
      kind === "episode" && parent?.kind === "season" ? parent : null;
    const series =
      (kind === "season" || kind === "episode") && parent?.kind === "series"
        ? parent
        : season?.parent?.kind === "series"
          ? season.parent
          : null;
    const source = season?.intents[0]?.profile ?? series?.intents[0]?.profile;
    return [id, profileIdForNewTarget(source)] as const;
  });
  const householdDefault = assignments.some(
    ([, profileId]) => profileId === null,
  )
    ? await readDefaultQualityProfile(tx, "series")
    : null;
  return new Map(
    assignments.map(([id, profileId]) => [id, profileId ?? householdDefault]),
  );
}

/** Preserve an assigned cut; a new cut uses the film assignment before the movie default. */
export async function resolveMovieQualityProfile(
  tx: Prisma.TransactionClient,
  scope: { mediaId: string; edition: MovieEditionKey },
  assignedProfileId: string | null,
): Promise<string | null> {
  if (assignedProfileId !== null) return assignedProfileId;
  if (scope.edition !== "default") {
    const film = await tx.mediaIntent.findUnique({
      where: targetWhere(defaultScope(scope.mediaId)),
      select: { profile: { select: inheritedProfile } },
    });
    const profileId = profileIdForNewTarget(film?.profile);
    if (profileId !== null) return profileId;
  }
  return readDefaultQualityProfile(tx, "movie");
}

async function readDefaultQualityProfile(
  tx: Prisma.TransactionClient,
  kind: "movie" | "series",
): Promise<string | null> {
  const configured = await tx.qualityProfileDefault.findUnique({
    where: { kind },
    select: { profile: { select: inheritedProfile } },
  });
  return profileIdForNewTarget(configured?.profile);
}

/** Retirement assigns a managed replacement, which cannot itself be retired. */
function profileIdForNewTarget(
  profile:
    | Pick<QualityProfile, "id" | "replacedByProfileId">
    | null
    | undefined,
): string | null {
  return profile?.replacedByProfileId ?? profile?.id ?? null;
}
