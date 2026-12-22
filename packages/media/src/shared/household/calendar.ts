import { z } from "zod";
import { DateTimeSchema } from "#shared/api.ts";
import { AvailabilitySchema } from "#shared/contract.ts";
import { ArtworkSchema } from "#shared/artwork/contract.ts";

/** Calendar dates are civil dates, never instants in the viewer's timezone. */
export const CalendarDateSchema = z.iso.date();
export const CalendarReleaseKindSchema = z.enum([
  "episode",
  "binge_drop",
  "theatrical",
  "digital",
  "physical",
]);
export const CalendarViewModeSchema = z.enum(["upcoming", "month", "tba"]);
export const CalendarFilterKindSchema = z.enum([
  "all",
  "movie",
  "series",
  "episode",
  "theatrical",
  "digital",
  "physical",
]);
export const CalendarScopeSchema = z.enum(["all", "mine"]);
export const SeriesStatusSchema = z.enum([
  "unknown",
  "continuing",
  "ended",
  "cancelled",
]);
export const MovieReleaseDateSchema = z
  .object({
    kind: CalendarReleaseKindSchema.exclude(["episode", "binge_drop"]),
    region: z.literal("US"),
    date: CalendarDateSchema.nullable(),
    precision: z.enum(["day", "unknown"]),
  })
  .refine(
    (value) => (value.date === null) === (value.precision === "unknown"),
    {
      error: "A release date must preserve its actual precision",
    },
  );
export type MovieReleaseDate = z.infer<typeof MovieReleaseDateSchema>;
export const CalendarCursorSchema = z.object({
  date: CalendarDateSchema.nullable(),
  id: z.string().min(1).max(160),
});

const BooleanQueryParamSchema = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((value) => value === true || value === "true" || value === "1")
  .default(false);

export const CalendarQuerySchema = z
  .object({
    view: CalendarViewModeSchema.default("upcoming"),
    from: CalendarDateSchema.optional(),
    to: CalendarDateSchema.optional(),
    kind: CalendarFilterKindSchema.default("all"),
    status: z.enum(["all", "available", "missing"]).default("all"),
    includeOwned: BooleanQueryParamSchema,
    scope: CalendarScopeSchema.default("all"),
    cursor: z.string().max(512).nullable().default(null),
    offset: z.coerce.number().int().min(0).max(10_000).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(100),
  })
  .superRefine((value, context) => {
    if (
      value.view !== "tba" &&
      (value.from === undefined || value.to === undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["from"],
        message: "Calendar date range requires from and to dates",
      });
    }
    if (
      value.from !== undefined &&
      value.to !== undefined &&
      (value.from > value.to ||
        Date.parse(value.to) - Date.parse(value.from) > 93 * 86_400_000)
    ) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "Choose a calendar range of at most 94 days",
      });
    }
    if (value.cursor === null) return;
    try {
      CalendarCursorSchema.parse(JSON.parse(value.cursor));
    } catch {
      context.addIssue({
        code: "custom",
        path: ["cursor"],
        message: "Invalid calendar cursor",
      });
    }
  });
export type CalendarQuery = z.infer<typeof CalendarQuerySchema>;

export const CalendarGroupedEpisodeSchema = z.object({
  id: z.string(),
  mediaId: z.string(),
  title: z.string(),
  seasonNumber: z.int().nonnegative(),
  episodeNumber: z.int().nonnegative(),
  availability: AvailabilitySchema,
  observedAt: DateTimeSchema.nullable(),
});
export type CalendarGroupedEpisode = z.infer<
  typeof CalendarGroupedEpisodeSchema
>;

export const CalendarEventSchema = z.object({
  id: z.string(),
  mediaId: z.string(),
  rootMediaId: z.string(),
  artwork: ArtworkSchema,
  title: z.string(),
  seriesTitle: z.string().nullable(),
  seasonNumber: z.int().nonnegative().nullable(),
  episodeNumber: z.int().nonnegative().nullable(),
  kind: CalendarReleaseKindSchema,
  region: z.literal("US").nullable(),
  date: CalendarDateSchema.nullable(),
  precision: z.enum(["day", "unknown"]),
  availability: AvailabilitySchema,
  observedAt: DateTimeSchema.nullable(),
  episodeCount: z.int().positive().optional(),
  episodeRange: z.string().optional(),
  groupedEpisodes: z.array(CalendarGroupedEpisodeSchema).optional(),
});
export const CalendarPageSchema = z.object({
  events: z.array(CalendarEventSchema).max(100),
  nextCursor: z.string().nullable(),
  totalCount: z.int().nonnegative().optional(),
  hasMore: z.boolean().optional(),
  tbaCount: z.int().nonnegative().optional(),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;
export const RemovalHistoryCursorSchema = z.object({
  createdAt: z.iso.datetime(),
  id: z.string().min(1).max(100),
});

export const RemovalHistoryQuerySchema = z
  .object({
    cursor: z.string().max(256).nullable().default(null),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .superRefine((value, context) => {
    if (value.cursor === null) return;
    try {
      RemovalHistoryCursorSchema.parse(JSON.parse(value.cursor));
    } catch {
      context.addIssue({
        code: "custom",
        path: ["cursor"],
        message: "Invalid removal history cursor",
      });
    }
  });
export type RemovalHistoryQuery = z.infer<typeof RemovalHistoryQuerySchema>;
export const RemovalHistoryItemSchema = z.object({
  id: z.string(),
  mediaId: z.string(),
  rootMediaId: z.string(),
  artwork: ArtworkSchema,
  title: z.string(),
  kind: z.enum(["movie", "series", "season", "episode"]),
  edition: z.string(),
  seriesTitle: z.string().nullable(),
  seasonNumber: z.int().nonnegative().nullable(),
  episodeNumber: z.int().nonnegative().nullable(),
  reason: z.enum([
    "owner_removed",
    "temporary_interest_released",
    "watched_by_requesters",
  ]),
  actor: z.enum(["owner", "automatic"]),
  requesterContext: z.enum(["your_request", "household"]),
  state: z.enum(["quarantined", "purged", "restored", "cancelled"]),
  quarantinedAt: DateTimeSchema,
  purgedAt: DateTimeSchema.nullable(),
  restoreDeadline: DateTimeSchema.nullable(),
  restoreState: z.enum(["recoverable", "restored", "reacquire", "unavailable"]),
});
export const RemovalHistoryPageSchema = z.object({
  items: z.array(RemovalHistoryItemSchema).max(100),
  nextCursor: z.string().nullable(),
});
