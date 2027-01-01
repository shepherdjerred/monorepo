import { z } from "zod";
import {
  ActivityGroupSchema,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlatformSchema,
  PlayerHomeKindSchema,
  PlayerSortFieldSchema,
  PlayerUuidSchema,
  SessionSummarySchema,
  SkinHashFieldSchema,
  StaffPlayerRowSummarySchema,
  type ActivityGroup,
  type Platform,
  type PlayerSortField,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export const PLAYER_DIRECTORY_API_PATH = "/api/v1/player-directory";
export const PLAYER_DIRECTORY_SUMMARY_API_PATH =
  "/api/v1/player-directory/summary";
export const PLAYER_DIRECTORY_SESSIONS_API_PATH =
  "/api/v1/player-directory/sessions";

export const DIRECTORY_PAGE_SIZES = [25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = DIRECTORY_PAGE_SIZES[0];
const MAX_PAGE_SIZE = 200;
const MAX_PAGE = 10_000;

/** What the address of `/players` asks for. */
export type DirectoryQuery = {
  readonly q: string;
  readonly group: ActivityGroup | null;
  readonly platform: Platform | null;
  readonly online: boolean;
  readonly town: string;
  readonly sort: PlayerSortField;
  readonly dir: "asc" | "desc";
  readonly page: number;
  readonly pageSize: number;
};

export const DEFAULT_DIRECTORY_QUERY: DirectoryQuery = {
  q: "",
  group: null,
  platform: null,
  online: false,
  town: "",
  sort: "activePlaytime",
  dir: "desc",
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
};

/** The first of these parameters that the address has. */
function first(params: URLSearchParams, ...names: string[]): string | null {
  for (const name of names) {
    const value = params.get(name);
    if (value !== null) return value;
  }
  return null;
}

function positiveInt(raw: string | null, fallback: number, max: number) {
  const value = Number(raw ?? "");
  return Number.isInteger(value) && value >= 1
    ? Math.min(value, max)
    : fallback;
}

/**
 * Reads every parameter the current site and its API took, under each name they
 * took it. A value that means nothing is ignored, as before.
 */
export function parseDirectoryQuery(params: URLSearchParams): DirectoryQuery {
  const group = ActivityGroupSchema.safeParse(
    first(params, "group", "activityGroup"),
  );
  const platform = PlatformSchema.safeParse(params.get("platform"));
  const sort = PlayerSortFieldSchema.safeParse(first(params, "sort", "sortBy"));
  const online = params.get("online")?.trim().toLowerCase();
  return {
    q: (first(params, "q", "search") ?? "").trim(),
    group: group.success ? group.data : null,
    platform: platform.success ? platform.data : null,
    online: online === "true" || online === "1",
    town: (params.get("town") ?? "").trim(),
    sort: sort.success ? sort.data : DEFAULT_DIRECTORY_QUERY.sort,
    // As the current page reads it: its links leave `dir=desc` out.
    dir: first(params, "dir", "order", "sortDir") === "asc" ? "asc" : "desc",
    page: positiveInt(params.get("page"), 1, MAX_PAGE),
    pageSize: positiveInt(
      first(params, "pageSize", "limit"),
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE,
    ),
  };
}

/** The query as an address writes it, with its `?`, or empty for the defaults. */
export function directorySearch(query: DirectoryQuery): string {
  const params = new URLSearchParams();
  const defaults = DEFAULT_DIRECTORY_QUERY;
  if (query.q !== "") params.set("q", query.q);
  if (query.group !== null) params.set("group", query.group);
  if (query.platform !== null) params.set("platform", query.platform);
  if (query.online) params.set("online", "true");
  if (query.town !== "") params.set("town", query.town);
  if (query.sort !== defaults.sort) params.set("sort", query.sort);
  if (query.dir !== defaults.dir) params.set("dir", query.dir);
  if (query.page !== defaults.page) params.set("page", String(query.page));
  if (query.pageSize !== defaults.pageSize)
    params.set("pageSize", String(query.pageSize));
  const search = params.toString();
  return search === "" ? "" : `?${search}`;
}

const PlayerIdentitySchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
});

export const DirectoryEntrySchema = z.strictObject({
  ...PlayerIdentitySchema.shape,
  nickname: z.string().nullable(),
  platform: PlatformSchema,
  online: z.boolean(),
  /** Time played, without time away. */
  activeMs: NonNegIntSchema,
  connectedMs: NonNegIntSchema,
  sessions: NonNegIntSchema,
  firstSeenAt: IsoTimestampSchema,
  /** From sessions. An online player's is the time of the answer. */
  lastSeenAt: IsoTimestampSchema,
  /** Only worked out when the list is filtered or sorted by it. */
  activity: z
    .strictObject({ index: z.number(), group: ActivityGroupSchema })
    .nullable(),
  home: z
    .strictObject({ kind: PlayerHomeKindSchema, name: z.string().nullable() })
    .nullable(),
  /** These are null until the server has sent the player's numbers. */
  powerLevel: NonNegIntSchema.nullable(),
  crystals: NonNegIntSchema.nullable(),
  rwfWins: NonNegIntSchema.nullable(),
  questPoints: NonNegIntSchema.nullable(),
  /** All time: the game's own files reach back before 2026. */
  unlocks: NonNegIntSchema.nullable(),
  blocksMined: NonNegIntSchema.nullable(),
  pvpKills: NonNegIntSchema,
  pvpDeaths: NonNegIntSchema,
  /** On the staff listener only. */
  staff: StaffPlayerRowSummarySchema.optional(),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;

export const PlayerDirectoryResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  items: z.array(DirectoryEntrySchema),
  total: NonNegIntSchema,
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
export type PlayerDirectoryResponse = z.infer<
  typeof PlayerDirectoryResponseSchema
>;

export const PlayerDirectorySummarySchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  players: NonNegIntSchema,
  newThisWeek: NonNegIntSchema,
  playedLastDay: NonNegIntSchema,
  peakOnline: NonNegIntSchema,
  maxPlayers: NonNegIntSchema,
  online: z.array(
    z.strictObject({
      ...PlayerIdentitySchema.shape,
      afk: z.boolean(),
      sessionStartedAt: IsoTimestampSchema,
    }),
  ),
  newest: z.array(
    z.strictObject({
      ...PlayerIdentitySchema.shape,
      firstSeenAt: IsoTimestampSchema,
    }),
  ),
});
export type PlayerDirectorySummary = z.infer<
  typeof PlayerDirectorySummarySchema
>;

/**
 * One visit, without where it was spent: of one player, only totals say that.
 */
export const PlayerVisitSchema = SessionSummarySchema.omit({
  primaryWorld: true,
  primaryMode: true,
});
export type PlayerVisit = z.infer<typeof PlayerVisitSchema>;

/** The newest visits of anyone. */
export const RecentSessionsResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  sessions: z.array(PlayerVisitSchema),
});
export type RecentSessionsResponse = z.infer<
  typeof RecentSessionsResponseSchema
>;
