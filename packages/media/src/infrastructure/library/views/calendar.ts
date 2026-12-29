import type { MediaActor } from "#application/auth.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { groupBingeDrops } from "#domain/calendar/binge-group.ts";
import {
  CalendarCursorSchema,
  CalendarEventSchema,
  CalendarPageSchema,
  CalendarQuerySchema,
  type CalendarEvent,
  type CalendarQuery,
} from "#shared/household/calendar.ts";
import type { Database } from "#infrastructure/database.ts";
import { repeatableRead } from "#infrastructure/locks.ts";
import {
  visibilityReader,
  type VisibilitySections,
} from "#infrastructure/visibility/access.ts";
import { rootArtwork } from "#infrastructure/library/views/artwork.ts";
import { queryCalendarSlots, type CalendarSlotRow } from "./calendar-query.ts";

export type CalendarReadSettings = {
  serverMachineId?: string | undefined;
  sections?: Partial<VisibilitySections> | undefined;
  today?: (() => string) | undefined;
};

const calendarAncestorSelect = {
  id: true,
  kind: true,
  title: true,
  parentId: true,
  posterPath: true,
  backdropPath: true,
} as const satisfies Prisma.MediaItemSelect;

const calendarMediaSelect = {
  ...calendarAncestorSelect,
  seasonNumber: true,
  episodeNumber: true,
  availability: true,
  parent: {
    select: {
      ...calendarAncestorSelect,
      parent: { select: calendarAncestorSelect },
    },
  },
} as const satisfies Prisma.MediaItemSelect;

const calendarReleaseSelect = {
  id: true,
  kind: true,
  region: true,
  date: true,
  precision: true,
  observedAt: true,
  media: { select: calendarMediaSelect },
} as const satisfies Prisma.MediaReleaseDateSelect;

type CalendarMedia = Prisma.MediaItemGetPayload<{
  select: typeof calendarMediaSelect;
}>;
type CalendarReleaseRow = Prisma.MediaReleaseDateGetPayload<{
  select: typeof calendarReleaseSelect;
}>;

function episodeSeries(media: CalendarMedia) {
  if (media.kind !== "episode") return null;
  return media.parent?.kind === "series"
    ? media.parent
    : (media.parent?.parent ?? null);
}

function toCalendarEvent(row: CalendarReleaseRow): CalendarEvent {
  const media = row.media;
  const series = episodeSeries(media);
  return CalendarEventSchema.parse({
    id: row.id,
    mediaId: media.id,
    rootMediaId: series?.id ?? media.id,
    artwork: rootArtwork(media),
    title: media.title,
    seriesTitle: series?.title ?? null,
    seasonNumber: media.seasonNumber,
    episodeNumber: media.episodeNumber,
    kind: row.kind,
    region: row.region === "US" ? "US" : null,
    date: row.date,
    precision: row.precision,
    availability: media.availability,
    observedAt: row.observedAt,
  });
}

function materializeSlots(
  slots: readonly CalendarSlotRow[],
  rowsById: ReadonlyMap<string, CalendarReleaseRow>,
): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  for (const slot of slots) {
    const slotEvents: CalendarEvent[] = [];
    for (const rowId of slot.rowIds) {
      const row = rowsById.get(rowId);
      if (row !== undefined) slotEvents.push(toCalendarEvent(row));
    }
    events.push(...groupBingeDrops(slotEvents));
  }
  return events;
}

export class PrismaCalendarApplication {
  constructor(
    private readonly db: Database,
    private readonly settings: CalendarReadSettings,
  ) {}

  list(actor: MediaActor, raw: CalendarQuery) {
    const query = CalendarQuerySchema.parse(raw);
    const cursor =
      query.cursor === null
        ? null
        : CalendarCursorSchema.parse(JSON.parse(query.cursor));
    const today =
      this.settings.today?.() ?? new Date().toISOString().slice(0, 10);
    return repeatableRead(this.db, async (tx) => {
      const reader = await visibilityReader(tx, actor, this.settings);
      const mapping = reader.user.plexIdentity;
      const slotPage = await queryCalendarSlots(tx, {
        actorId: actor.id,
        owner: reader.owner,
        permittedMediaKinds: mapping?.permittedMediaKinds ?? [],
        permittedSectionIds: mapping?.permittedSectionIds ?? [],
        defaultMovieSection: this.settings.sections?.movie ?? null,
        defaultSeriesSection: this.settings.sections?.series ?? null,
        query,
        cursor,
        today,
      });

      const allRowIds = slotPage.slots.flatMap((slot) => slot.rowIds);
      const rows =
        allRowIds.length === 0
          ? []
          : await tx.mediaReleaseDate.findMany({
              where: { id: { in: allRowIds } },
              select: calendarReleaseSelect,
            });
      const rowsById = new Map(rows.map((row) => [row.id, row]));
      const events = materializeSlots(slotPage.slots, rowsById);
      const last = slotPage.slots.at(-1);
      return CalendarPageSchema.parse({
        events,
        nextCursor:
          last !== undefined && slotPage.hasMore
            ? JSON.stringify({ date: last.slotDate, id: last.slotId })
            : null,
        totalCount: slotPage.totalCount,
        hasMore: slotPage.hasMore,
        tbaCount: slotPage.tbaCount,
      });
    });
  }
}
