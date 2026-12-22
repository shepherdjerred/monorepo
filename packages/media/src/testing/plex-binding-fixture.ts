import { rm } from "node:fs/promises";
import type { Database } from "#infrastructure/database.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type {
  PlexAccess,
  PlexExecution,
} from "#shared/plex-events/contract.ts";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { PlexClient, type PlexItem } from "#integrations/plex.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { queryFixtureDatabase } from "#testing/query-client.ts";

let nextSyntheticItemId = 500;

export function bindingTestExecution(): PlexExecution {
  const signal = new AbortController().signal;
  return {
    signal,
    checkpoint: () => {
      signal.throwIfAborted();
      return Promise.resolve();
    },
  };
}

/** Real physical producer retaining the reservations required by subsequent Network publication. */
export async function preparePhysicalPublication(
  files: Awaited<ReturnType<typeof mappedPublicationFixture>>,
) {
  const acquired = await files.acquisition();
  const activities = createMediaFileActivities(files.context);
  const staged = await activities.inspectAndStageMedia(acquired.input);
  if (staged.status !== "staged")
    throw new Error(
      `Real pending publication failed to stage: ${JSON.stringify(staged)}`,
    );
  const promoted = await activities.promoteMediaFiles(acquired.input);
  if (promoted.status !== "published")
    throw new Error(
      `Real pending publication failed to promote: ${JSON.stringify(promoted)}`,
    );
  const attempt = await files.context.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: acquired.attempt.id },
  });
  const entry = FilePlanSchema.parse(attempt.filePlan)[0];
  if (entry === undefined)
    throw new Error("Real pending publication omitted its file");
  return { ...acquired, entry };
}

/** Real PG/files publication; external Plex metadata is an injected fixture. */
export async function plexBindingFixture(
  db: Database,
  network: MediaAutomationContext,
  options: { publicationPending?: boolean } = {},
) {
  const files = await mappedPublicationFixture(db);
  try {
    const published =
      options.publicationPending === true
        ? await preparePhysicalPublication(files)
        : await files.published();
    const asset = await db.libraryAsset.findUniqueOrThrow({
      where: { id: published.entry.assetId },
    });
    const calls: string[] = [];
    const ratingKey = String(nextSyntheticItemId++);
    const partId = nextSyntheticItemId++;
    const item = {
      ratingKey,
      type: "movie",
      title: files.media.title,
      Guid: [{ id: `tmdb://${String(files.media.tmdbId)}` }],
      Media: [
        {
          Part: [
            { id: partId, file: asset.path, size: Number(asset.sizeBytes) },
          ],
        },
      ],
    };
    const movieAccess: PlexAccess = {
      serverMachineId: "fixture-server",
      sectionType: "movie",
      sectionId: "1",
    };
    const context: MediaAutomationContext = {
      ...network,
      plexAccess: (sectionType) =>
        Promise.resolve({
          serverMachineId: "fixture-server",
          sectionType,
          sectionId: sectionType === "movie" ? "1" : "2",
        }),
      plex: new PlexClient(
        {
          baseUrl: "http://plex.fixture",
          token: "synthetic",
          clientIdentifier: "synthetic",
        },
        (url) => {
          calls.push(url.pathname);
          const common = basicPlexFixtureResponse(
            url,
            movieAccess,
            "Synthetic",
          );
          if (common !== null) return Promise.resolve(common);
          if (url.pathname === "/library/sections/1/all")
            return Promise.resolve(
              Response.json({
                MediaContainer: { size: 1, totalSize: 1, Metadata: [item] },
              }),
            );
          return url.pathname === `/library/metadata/${ratingKey}`
            ? Promise.resolve(
                Response.json({
                  MediaContainer: { size: 1, Metadata: [item] },
                }),
              )
            : Promise.reject(
                new Error(`Unexpected synthetic Plex request ${url.pathname}`),
              );
        },
      ),
    };
    return { files, published, asset, calls, item, context };
  } catch (error) {
    await rm(files.directory, { recursive: true, force: true });
    throw error;
  }
}

/** Injected Plex transport for TV series fixtures. */
export async function tvBindingContext(
  db: Database,
  base: MediaAutomationContext,
  mediaIds: readonly string[],
  options: { ratingKeyBase?: number } = {},
) {
  const showKey = String(options.ratingKeyBase ?? 10);
  const seasonKey = String((options.ratingKeyBase ?? 19) + 1);
  const episodeBase = (options.ratingKeyBase ?? 998) + 2;
  const rows = await db.assetCoverage.findMany({
    where: {
      mediaId: { in: [...mediaIds] },
      current: true,
      edition: "default",
    },
    include: { asset: true, media: { include: { parent: true } } },
    orderBy: { mediaId: "asc" },
  });
  const series = rows[0]?.media.parent;
  if (
    series?.kind !== "series" ||
    series.tmdbId === null ||
    rows.some((row) => row.media.parentId !== series.id)
  )
    throw new Error("TV binding fixture requires complete series coverage");
  const catalog = await db.mediaItem.findMany({
    where: { kind: "episode", parentId: series.id },
    orderBy: { episodeNumber: "asc" },
  });
  const items: PlexItem[] = catalog.map((media, index) => {
    const coverage = rows.find((row) => row.mediaId === media.id);
    return {
      ratingKey: String(episodeBase + index),
      type: "episode",
      title: media.title,
      index: media.episodeNumber ?? index + 1,
      parentIndex: media.seasonNumber ?? 1,
      parentRatingKey: seasonKey,
      grandparentRatingKey: showKey,
      Media: [
        {
          Part: [
            {
              id:
                (options.ratingKeyBase ?? 0) +
                (coverage === undefined ? 20_000 + index : 10_000 + index),
              file: coverage?.asset.path ?? `/data/tv/foreign/${media.id}.mkv`,
              size: Number(coverage?.asset.sizeBytes ?? 1n),
            },
          ],
        },
      ],
    };
  });
  const show: PlexItem = {
    ratingKey: showKey,
    type: "show",
    title: series.title,
    Guid: [{ id: `tmdb://${String(series.tmdbId)}` }],
  };
  const season: PlexItem = {
    ratingKey: seasonKey,
    type: "season",
    title: "Season 1",
    index: 1,
    parentRatingKey: showKey,
  };
  const metadata = new Map<string, PlexItem>([
    [show.ratingKey, show],
    [season.ratingKey, season],
    ...items.map((item) => [item.ratingKey, item] as const),
  ]);
  const calls: string[] = [];
  const access = await base.plexAccess("show");
  const context: MediaAutomationContext = {
    ...base,
    plex: new PlexClient(
      {
        baseUrl: "http://plex.fixture",
        token: "synthetic",
        clientIdentifier: "tv-fixture",
      },
      (url) => {
        calls.push(url.pathname);
        const common = basicPlexFixtureResponse(url, access, "TV");
        if (common !== null) return Promise.resolve(common);
        if (url.pathname === `/library/sections/${access.sectionId}/all`)
          return Promise.resolve(
            Response.json({
              MediaContainer: {
                size: items.length,
                totalSize: items.length,
                Metadata: items,
              },
            }),
          );
        const item = metadata.get(
          url.pathname.slice("/library/metadata/".length),
        );
        return item !== undefined &&
          url.pathname.startsWith("/library/metadata/")
          ? Promise.resolve(
              Response.json({ MediaContainer: { size: 1, Metadata: [item] } }),
            )
          : Promise.reject(
              new Error(`Unexpected TV fixture Plex request: ${url.pathname}`),
            );
      },
    ),
  };
  return { context, items, show, season, calls };
}

function resolveQuarantineDates(
  timing: "elapsed" | "current_transition" | undefined,
  current: { committedAt: Date; purgeAfter: Date },
) {
  if (timing !== "current_transition") return current;
  const committedAt = new Date();
  return {
    committedAt,
    purgeAfter: new Date(committedAt.getTime() + 7 * 86_400_000),
  };
}

/** Backdate quarantine timestamps on first write for elapsed-quarantine tests. */
export function elapsedQuarantineClient(
  db: Database,
  input: {
    decisionId: string;
    operationId: string;
    mediaIds: readonly string[];
    timing?: "elapsed" | "current_transition";
  },
) {
  let committedAt = new Date(Date.now() - 8 * 86_400_000);
  let purgeAfter = new Date(committedAt.getTime() + 7 * 86_400_000);
  const targetMedia = new Set(input.mediaIds);
  let transitioned = false;
  const client = queryFixtureDatabase(db, {
    query: {
      retentionDecision: {
        async updateMany({ args, query }) {
          if (args.data.state !== "quarantined") return query(args);
          transitioned = true;
          ({ committedAt, purgeAfter } = resolveQuarantineDates(input.timing, {
            committedAt,
            purgeAfter,
          }));
          return query({
            ...args,
            data: { ...args.data, quarantinedAt: committedAt, purgeAfter },
          });
        },
      },
    },
  });
  return Promise.resolve({
    db: client,
    assertCommitted: async () => {
      if (!transitioned)
        throw new Error("Quarantine transition was not observed");
      const decisions = await db.retentionDecision.findMany({
        where: { mediaId: { in: [...targetMedia] }, state: "quarantined" },
      });
      if (decisions.length === 0)
        throw new Error("No quarantined decisions persisted");
      return { committedAt, purgeAfter };
    },
  });
}

/** Handle common Plex fixture endpoints (/identity, /library/sections, section refresh). */
export function basicPlexFixtureResponse(
  url: URL,
  access: PlexAccess,
  title: string,
): Response | null {
  if (url.pathname === "/identity")
    return Response.json({
      MediaContainer: { machineIdentifier: access.serverMachineId },
    });
  if (url.pathname === "/library/sections")
    return Response.json({
      MediaContainer: {
        size: 1,
        Directory: [{ key: access.sectionId, type: access.sectionType, title }],
      },
    });
  if (url.pathname === `/library/sections/${access.sectionId}/refresh`)
    return new Response(null, { status: 200 });
  return null;
}
