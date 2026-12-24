import type { LegacyTitle } from "#domain/legacy-handover/step.ts";
import { MediaRequestCommands } from "#infrastructure/request-commands.ts";
import type { LegacyHandoverContext } from "./context.ts";

const SUBJECT = "legacy-handover";

/**
 * Asks Media, for the owner, to do what the old app was still going to: fetch
 * new episodes of a continuing series and any it never found. Returns the
 * request that follows new episodes, unless the owner already has their own.
 */
export async function followTitle(
  context: LegacyHandoverContext,
  title: LegacyTitle,
): Promise<string | null> {
  if (title.kind === "movie") return null;
  const series = await context.db.mediaItem.findUniqueOrThrow({
    where: { kind_tmdbId: { kind: "series", tmdbId: title.tmdbId } },
  });
  const missing =
    title.missing.length === 0
      ? []
      : await context.db.mediaItem.findMany({
          where: {
            kind: "episode",
            parent: { parentId: series.id },
            OR: title.missing.map(({ season, episode }) => ({
              seasonNumber: season,
              episodeNumber: episode,
            })),
          },
          select: { id: true },
          orderBy: { id: "asc" },
        });
  const owner = await context.db.mediaUser.findFirstOrThrow({
    where: { role: "owner" },
  });
  const wanted = await withoutOwnRequest(context, owner.id, [
    ...missing.map((episode) => episode.id),
    ...(title.continuing ? [series.id] : []),
  ]);
  const commands = await requestCommands(context);
  let followRequestId: string | null = null;
  for (const mediaId of wanted) {
    const result = await commands.createOperatorRequest(
      owner,
      `${SUBJECT}:${crypto.randomUUID()}`,
      {
        mediaId,
        subtitleLanguages: [],
        includeSpecials: false,
        keepingPolicy: "temporary",
        ...(mediaId === series.id
          ? { includeFutureEpisodes: true, onlyNewEpisodes: true }
          : {}),
      },
      {
        subject: SUBJECT,
        origin: "handover",
        refreshAccess: () =>
          context.refreshRequesterAccess(
            [{ userId: owner.id, actorId: owner.id }],
            context.plexBindingExecution(),
          ),
      },
    );
    if (mediaId === series.id) followRequestId = result.requestId ?? null;
  }
  if (followRequestId !== null || !title.continuing) return followRequestId;
  const existing = await context.db.mediaRequest.findFirst({
    where: { userId: owner.id, mediaId: series.id, origin: "handover" },
    select: { id: true },
  });
  return existing?.id ?? null;
}

/** What the owner already asked for keeps their own choices, and a retry finds its own. */
async function withoutOwnRequest(
  context: LegacyHandoverContext,
  userId: string,
  mediaIds: readonly string[],
) {
  const own = await context.db.mediaRequest.findMany({
    where: {
      userId,
      mediaId: { in: [...mediaIds] },
      active: true,
      excluded: false,
    },
    select: { mediaId: true },
  });
  const asked = new Set(own.map((request) => request.mediaId));
  return mediaIds.filter((mediaId) => !asked.has(mediaId));
}

export async function endFollow(
  context: LegacyHandoverContext,
  requestId: string,
) {
  const request = await context.db.mediaRequest.findUnique({
    where: { id: requestId },
    include: { user: true },
  });
  // The owner asked for it personally since, or it has already ended.
  if (request?.active !== true || request.origin !== "handover") return;
  const commands = await requestCommands(context);
  await commands.cancelRequest(
    request.user,
    `${SUBJECT}:end:${request.id}:${String(request.version)}`,
    request.id,
    request.version,
  );
}

async function requestCommands(context: LegacyHandoverContext) {
  return new MediaRequestCommands(context.db, {
    keepDays: 30,
    sections: await context.permittedSections(),
    ...(context.serverMachineId === undefined
      ? {}
      : { serverMachineId: context.serverMachineId }),
  });
}
