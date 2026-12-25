import { z } from "zod";
import {
  XMirrorPreferenceSchema,
  type StoryCategoryScoreDto,
  type StoryMirrorLink,
  type TweetPreview,
} from "./categories.ts";

export const FeedKindSchema = z.enum([
  "top",
  "new",
  "best",
  "ask",
  "show",
  "jobs",
]);
export type FeedKind = z.infer<typeof FeedKindSchema>;

export const ChronoFilterSchema = z.enum([
  "top10",
  "top20",
  "top50pct",
  "homepage",
  "all",
]);
export type ChronoFilter = z.infer<typeof ChronoFilterSchema>;

export const NoteColorSchema = z.enum([
  "NONE",
  "AMBER",
  "GREEN",
  "BLUE",
  "RED",
  "GRAY",
]);
export type NoteColor = z.infer<typeof NoteColorSchema>;

export const SavedKindSchema = z.enum(["BOOKMARK", "HN_FAVORITE"]);
export type SavedKind = z.infer<typeof SavedKindSchema>;

export const MuteFilterKindSchema = z.enum(["DOMAIN", "KEYWORD"]);
export type MuteFilterKind = z.infer<typeof MuteFilterKindSchema>;

export const PaletteSchema = z.enum(["classic", "catppuccin"]);
export const ColorModeSchema = z.enum(["system", "light", "dark"]);

export const ArchiveProviderSchema = z.enum([
  "archive-today",
  "wayback",
  "none",
]);
export type ArchiveProvider = z.infer<typeof ArchiveProviderSchema>;

/** A change to some preferences. It has no defaults, so the rest are kept. */
export const AccountPreferencesPatchSchema = z
  .object({
    defaultHome: z.enum(["top", "chrono"]),
    chronoFilter: ChronoFilterSchema,
    palette: PaletteSchema,
    colorMode: ColorModeSchema,
    showKnownUsers: z.boolean(),
    archiveProvider: ArchiveProviderSchema,
    xMirrorPreference: XMirrorPreferenceSchema,
    dimMutedSubmissions: z.boolean(),
    openExternalInNewTab: z.boolean(),
  })
  .partial();

const preferenceFields = AccountPreferencesPatchSchema.required().shape;
export const AccountPreferencesSchema = z.object({
  defaultHome: preferenceFields.defaultHome.default("top"),
  chronoFilter: preferenceFields.chronoFilter.default("all"),
  palette: preferenceFields.palette.default("classic"),
  colorMode: preferenceFields.colorMode.default("system"),
  showKnownUsers: preferenceFields.showKnownUsers.default(true),
  archiveProvider: preferenceFields.archiveProvider.default("archive-today"),
  xMirrorPreference: preferenceFields.xMirrorPreference.default("original"),
  dimMutedSubmissions: preferenceFields.dimMutedSubmissions.default(true),
  openExternalInNewTab: preferenceFields.openExternalInNewTab.default(false),
});
export type AccountPreferences = z.infer<typeof AccountPreferencesSchema>;

export const DEFAULT_ACCOUNT_PREFERENCES: AccountPreferences =
  AccountPreferencesSchema.parse({});

export type RichTextInline =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "italic"; readonly children: readonly RichTextInline[] }
  | { readonly type: "bold"; readonly children: readonly RichTextInline[] }
  | { readonly type: "code"; readonly value: string }
  | {
      readonly type: "link";
      readonly href: string;
      readonly label: string;
    }
  | { readonly type: "br" };

export type RichTextBlock =
  | { readonly type: "paragraph"; readonly children: readonly RichTextInline[] }
  | { readonly type: "pre"; readonly value: string };

export const UserNoteDtoSchema = z.object({
  id: z.string(),
  targetUsername: z.string(),
  note: z.string(),
  tag: z.string().nullable(),
  color: NoteColorSchema,
  muted: z.boolean(),
  updatedAt: z.string(),
});
export type UserNoteDto = z.infer<typeof UserNoteDtoSchema>;

export const UpsertUserNoteInputSchema = z.object({
  targetUsername: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[\w-]+$/u, "Invalid Hacker News username"),
  note: z.string().trim().max(500).default(""),
  tag: z
    .string()
    .trim()
    .max(24)
    .optional()
    .transform((v) => (v === undefined || v.length === 0 ? null : v)),
  color: NoteColorSchema.default("NONE"),
  muted: z.boolean().default(false),
});
export type UpsertUserNoteInput = z.infer<typeof UpsertUserNoteInputSchema>;

export const MuteFilterDtoSchema = z.object({
  id: z.string(),
  kind: MuteFilterKindSchema,
  pattern: z.string(),
  createdAt: z.string(),
});
export type MuteFilterDto = z.infer<typeof MuteFilterDtoSchema>;

export const SavedItemDtoSchema = z.object({
  itemId: z.number().int().positive(),
  kind: SavedKindSchema,
  titleSnapshot: z.string().nullable(),
  urlSnapshot: z.string().nullable(),
  authorSnapshot: z.string().nullable(),
  /** The start of a saved comment, whose title is its story's. */
  excerptSnapshot: z.string().nullable(),
  createdAt: z.string(),
});
export type SavedItemDto = z.infer<typeof SavedItemDtoSchema>;

export const ViewerSessionInfoSchema = z.object({
  id: z.string(),
  userAgent: z.string().nullable(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  current: z.boolean(),
});
export type ViewerSessionInfo = z.infer<typeof ViewerSessionInfoSchema>;

export const ViewerStateSchema = z.object({
  authenticated: z.boolean(),
  account: z
    .object({
      id: z.string(),
      hnUsername: z.string(),
      hnSessionValid: z.boolean(),
      hnKarma: z.number().int().nullable(),
      hnSyncedAt: z.string().nullable(),
      preferences: AccountPreferencesSchema,
    })
    .nullable(),
  flags: z.object({
    loginEnabled: z.boolean(),
    writesEnabled: z.boolean(),
    categorizationEnabled: z.boolean().default(true),
    customCategoriesEnabled: z.boolean().default(true),
  }),
});
export type ViewerState = z.infer<typeof ViewerStateSchema>;

export type StoryItem = {
  readonly id: number;
  readonly rank: number | null;
  readonly bestRank: number | null;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly score: number;
  readonly descendants: number;
  readonly time: number; // Unix seconds
  readonly itemType: "story" | "job" | "poll";
  readonly dead: boolean;
  readonly upvoted: boolean;
  readonly bookmarked: boolean;
  readonly favorited: boolean;
  readonly hidden: boolean;
  readonly visited: boolean;
  readonly newCommentsCount: number;
  readonly filteredReason: string | null;
  readonly authorNote: UserNoteDto | null;
  readonly categoryScores?: readonly StoryCategoryScoreDto[] | undefined;
  readonly mirrors?: readonly StoryMirrorLink[] | undefined;
  readonly tweetPreview?: TweetPreview | null | undefined;
};

export type CommentNode = {
  readonly id: number;
  readonly parentId: number;
  readonly by: string | null;
  readonly time: number; // Unix seconds
  readonly blocks: readonly RichTextBlock[];
  readonly deleted: boolean;
  readonly dead: boolean;
  readonly depth: number;
  readonly descendantCount: number;
  readonly isOp: boolean;
  readonly isNewSinceLastVisit: boolean;
  readonly upvoted: boolean;
  readonly favorited: boolean;
  readonly authorNote: UserNoteDto | null;
  readonly children: readonly CommentNode[];
};

export type StoryDetail = {
  readonly id: number;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly score: number;
  readonly descendants: number;
  readonly time: number;
  readonly itemType: "story" | "job" | "poll" | "comment";
  readonly textBlocks: readonly RichTextBlock[];
  readonly upvoted: boolean;
  readonly bookmarked: boolean;
  readonly favorited: boolean;
  readonly hidden: boolean;
  readonly authorNote: UserNoteDto | null;
  readonly previousVisit: {
    readonly lastVisitedAt: string;
    readonly lastCommentCount: number;
    readonly maxSeenCommentId: number;
  } | null;
  readonly newCommentIds: readonly number[];
  readonly comments: readonly CommentNode[];
  readonly source: "algolia" | "firebase" | "fixture";
  readonly categoryScores?: readonly StoryCategoryScoreDto[] | undefined;
  readonly mirrors?: readonly StoryMirrorLink[] | undefined;
  readonly tweetPreview?: TweetPreview | null | undefined;
};

export type SearchHit = {
  readonly id: number;
  readonly kind: "story" | "comment";
  readonly title: string | null;
  readonly storyId: number | null;
  readonly storyTitle: string | null;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly points: number | null;
  readonly numComments: number | null;
  readonly time: number;
  readonly commentBlocks: readonly RichTextBlock[];
  readonly authorNote: UserNoteDto | null;
};

export type UserProfile = {
  readonly username: string;
  readonly karma: number;
  readonly created: number; // Unix seconds
  readonly aboutBlocks: readonly RichTextBlock[];
  readonly note: UserNoteDto | null;
  readonly recentStories: readonly SearchHit[];
  readonly recentComments: readonly SearchHit[];
};

export const HnRankSnapshotSummarySchema = z.object({
  skippedByFlag: z.boolean(),
  fetched: z.number().int().nonnegative(),
  upserted: z.number().int().nonnegative(),
  frontPageCount: z.number().int().nonnegative(),
  backfilled: z.number().int().nonnegative(),
});
export type HnRankSnapshotSummary = z.infer<typeof HnRankSnapshotSummarySchema>;

export const SearchQueryInputSchema = z.object({
  q: z.string().trim().max(200).default(""),
  type: z.enum(["all", "story", "comment"]).default("story"),
  sort: z.enum(["relevance", "date"]).default("relevance"),
  range: z.enum(["24h", "week", "month", "year", "all"]).default("all"),
  author: z.string().trim().max(64).optional(),
  minPoints: z.number().int().min(0).max(100_000).optional(),
  page: z.number().int().min(0).max(50).default(0),
});
export type SearchQueryInput = z.infer<typeof SearchQueryInputSchema>;

export function extractDomain(
  rawUrl: string | null | undefined,
): string | null {
  if (rawUrl === null || rawUrl === undefined || rawUrl.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (host === "github.com" || host === "twitter.com" || host === "x.com") {
      const seg = parsed.pathname.split("/").find((part) => part.length > 0);
      return seg === undefined ? host : `${host}/${seg}`;
    }
    return host;
  } catch {
    return null;
  }
}

export function buildArchiveUrl(
  url: string,
  provider: ArchiveProvider,
): string | null {
  if (provider === "none") return null;
  if (provider === "wayback") {
    return `https://web.archive.org/web/*/${encodeURI(url)}`;
  }
  return `https://archive.today/newest/${encodeURIComponent(url)}`;
}

export function hnItemUrl(itemId: number): string {
  return `https://news.ycombinator.com/item?id=${String(itemId)}`;
}

export function hnReplyUrl(itemId: number): string {
  return `https://news.ycombinator.com/reply?id=${String(itemId)}`;
}

export function hnUserUrl(username: string): string {
  return `https://news.ycombinator.com/user?id=${encodeURIComponent(username)}`;
}
