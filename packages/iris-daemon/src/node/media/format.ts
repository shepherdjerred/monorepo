import { z } from "zod";

const EpisodesSchema = z.object({ available: z.number(), total: z.number() });

const CatalogItemSchema = z.object({
  externalId: z.number(),
  kind: z.enum(["movie", "series"]),
  title: z.string(),
  date: z.string().optional(),
  overview: z.string().optional(),
  library: z
    .object({
      mediaId: z.string().optional(),
      availability: z.string().nullable().optional(),
      episodes: EpisodesSchema.nullable().optional(),
      requested: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});

export const CatalogPageSchema = z.object({
  page: z.number().optional(),
  totalPages: z.number().optional(),
  results: z.array(CatalogItemSchema),
});

export const CatalogDetailSchema = CatalogItemSchema.extend({
  runtimeMinutes: z.number().nullable().optional(),
  seasons: z
    .array(
      z.object({
        seasonNumber: z.number(),
        episodeCount: z.number(),
        title: z.string(),
      }),
    )
    .optional(),
});

export const LibraryPageSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.string(),
      year: z.number().nullable().optional(),
      policy: z.string().optional(),
      availability: z.string().nullable().optional(),
      episodes: EpisodesSchema.nullable().optional(),
    }),
  ),
  nextCursor: z.string().nullable().optional(),
});

export const RequestListSchema = z.array(
  z.object({
    id: z.string(),
    mediaId: z.string(),
    active: z.boolean().optional(),
    rootTitle: z.string().optional(),
    media: z
      .object({
        kind: z.string(),
        title: z.string(),
        year: z.number().nullable().optional(),
        availability: z.string(),
      })
      .optional(),
  }),
);

export const AdoptSchema = z.object({
  mediaId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
});

export const CommandResultSchema = z.object({
  operationId: z.string().optional(),
  requestId: z.string().optional(),
  mediaId: z.string().optional(),
  status: z.string().optional(),
});

export const CalendarPageSchema = z.object({
  events: z.array(
    z.object({
      title: z.string(),
      seriesTitle: z.string().nullable().optional(),
      kind: z.string(),
      date: z.string().nullable().optional(),
      availability: z.string(),
    }),
  ),
});

export const ActivityListSchema = z.array(
  z.object({
    id: z.string(),
    kind: z.string(),
    mediaId: z.string().nullable().optional(),
    status: z.string(),
    updatedAt: z.string(),
  }),
);

function formatAvailability(
  availability: string | null | undefined,
  episodes:
    | { readonly available: number; readonly total: number }
    | null
    | undefined,
  requested?: boolean,
): string {
  if (availability !== undefined && availability !== null) return availability;
  if (episodes !== undefined && episodes !== null) {
    return `${String(episodes.available)}/${String(episodes.total)} eps`;
  }
  return requested === true ? "requested" : "in library";
}

export function formatCatalogItems(
  items: readonly z.infer<typeof CatalogItemSchema>[],
): string {
  if (items.length === 0) return "No matching titles found.";
  return items
    .map((item) => {
      const yr =
        item.date !== undefined && item.date.length >= 4
          ? ` (${item.date.slice(0, 4)})`
          : "";
      const status =
        item.library === undefined || item.library === null
          ? "not in library"
          : formatAvailability(
              item.library.availability,
              item.library.episodes,
              item.library.requested,
            );
      return `[${item.kind}] tmdb:${String(item.externalId)} — ${item.title}${yr} (${status})`;
    })
    .join("\n");
}

export function formatCatalogDetail(
  data: z.infer<typeof CatalogDetailSchema>,
): string {
  const datePart =
    data.date !== undefined && data.date !== "" ? ` (${data.date})` : "";
  const lines = [
    `${data.title} [${data.kind}, tmdb:${String(data.externalId)}]${datePart}`,
  ];
  if (data.runtimeMinutes !== undefined && data.runtimeMinutes !== null) {
    lines.push(`Runtime: ${String(data.runtimeMinutes)} min`);
  }
  if (data.seasons !== undefined && data.seasons.length > 0) {
    lines.push(`Seasons: ${String(data.seasons.length)}`);
  }
  if (data.overview !== undefined && data.overview !== "") {
    lines.push(`Overview: ${data.overview.slice(0, 280)}`);
  }
  return lines.join("\n");
}

export function formatLibraryItems(
  items: z.infer<typeof LibraryPageSchema>["items"],
): string {
  if (items.length === 0) return "No library items matched.";
  return items
    .map((item) => {
      const yr =
        item.year === undefined || item.year === null
          ? ""
          : ` (${String(item.year)})`;
      return `[${item.kind}] ${item.title}${yr} — ${formatAvailability(item.availability, item.episodes)} (policy: ${item.policy ?? "unknown"}, id: ${item.id})`;
    })
    .join("\n");
}

export function formatRequests(
  items: z.infer<typeof RequestListSchema>,
): string {
  if (items.length === 0) return "No media requests.";
  return items
    .map(
      (r) =>
        `#${r.id} [${r.media?.kind ?? "media"}] ${r.rootTitle ?? r.media?.title ?? r.mediaId} — ${r.media?.availability ?? "unknown"}`,
    )
    .join("\n");
}

export function formatCalendarEvents(
  events: z.infer<typeof CalendarPageSchema>["events"],
): string {
  if (events.length === 0) return "No upcoming calendar releases.";
  return events
    .map((e) => {
      const series = e.seriesTitle ?? "";
      const title = series === "" ? e.title : `${series} — ${e.title}`;
      return `${e.date ?? "TBA"} [${e.kind}] ${title} (${e.availability})`;
    })
    .join("\n");
}

export function formatActivityOps(
  ops: z.infer<typeof ActivityListSchema>,
): string {
  if (ops.length === 0) return "No recent activity.";
  return ops
    .map((op) => {
      const mediaPart =
        op.mediaId !== undefined && op.mediaId !== null && op.mediaId !== ""
          ? ` media:${op.mediaId}`
          : "";
      return `[${op.status}] ${op.kind} (${op.updatedAt})${mediaPart}`;
    })
    .join("\n");
}
