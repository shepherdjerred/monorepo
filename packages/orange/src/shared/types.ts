import { z } from "zod";
import {
  CHRONO_FILTERS,
  DEFAULT_ACCOUNT_PREFERENCES,
  SEARCH_RANGES,
  SEARCH_SORTS,
  SEARCH_TYPES,
} from "./choices.ts";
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

export const ChronoFilterSchema = z.enum(CHRONO_FILTERS);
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

const preferenceFields = z.object({
  defaultHome: z.enum(["top", "chrono"]),
  chronoFilter: ChronoFilterSchema,
  palette: PaletteSchema,
  colorMode: ColorModeSchema,
  showKnownUsers: z.boolean(),
  archiveProvider: ArchiveProviderSchema,
  xMirrorPreference: XMirrorPreferenceSchema,
  dimMutedSubmissions: z.boolean(),
  openExternalInNewTab: z.boolean(),
});
export type AccountPreferences = z.infer<typeof preferenceFields>;

/** A change to some preferences. It has no defaults, so the rest are kept. */
export const AccountPreferencesPatchSchema = preferenceFields.partial();

const preferenceShape = preferenceFields.shape;
export const AccountPreferencesSchema = z.object({
  defaultHome: preferenceShape.defaultHome.default(
    DEFAULT_ACCOUNT_PREFERENCES.defaultHome,
  ),
  chronoFilter: preferenceShape.chronoFilter.default(
    DEFAULT_ACCOUNT_PREFERENCES.chronoFilter,
  ),
  palette: preferenceShape.palette.default(DEFAULT_ACCOUNT_PREFERENCES.palette),
  colorMode: preferenceShape.colorMode.default(
    DEFAULT_ACCOUNT_PREFERENCES.colorMode,
  ),
  showKnownUsers: preferenceShape.showKnownUsers.default(
    DEFAULT_ACCOUNT_PREFERENCES.showKnownUsers,
  ),
  archiveProvider: preferenceShape.archiveProvider.default(
    DEFAULT_ACCOUNT_PREFERENCES.archiveProvider,
  ),
  xMirrorPreference: preferenceShape.xMirrorPreference.default(
    DEFAULT_ACCOUNT_PREFERENCES.xMirrorPreference,
  ),
  dimMutedSubmissions: preferenceShape.dimMutedSubmissions.default(
    DEFAULT_ACCOUNT_PREFERENCES.dimMutedSubmissions,
  ),
  openExternalInNewTab: preferenceShape.openExternalInNewTab.default(
    DEFAULT_ACCOUNT_PREFERENCES.openExternalInNewTab,
  ),
});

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
  /** The story ID for a saved comment. Null for stories. */
  storyId: z.number().int().positive().nullable(),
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

export type PollOption = {
  readonly id: number;
  readonly text: string;
  readonly points: number;
};

export type ItemDetailBase = {
  readonly id: number;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly score: number;
  readonly descendants: number;
  readonly time: number;
  readonly itemType: "story" | "job" | "poll" | "comment";
  readonly dead?: boolean | undefined;
  readonly parentId: number | null;
  readonly storyId: number | null;
  readonly storyTitle: string | null;
  readonly pollOptions?: readonly PollOption[] | undefined;
  readonly textBlocks: readonly RichTextBlock[];
  readonly source: "algolia" | "firebase" | "fixture";
};

export type StoryDetail = ItemDetailBase & {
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

export type UserThreadEntry = {
  readonly comment: CommentNode;
  readonly storyId: number;
  readonly storyTitle: string;
  readonly parentId: number;
};

export type UserReplyEntry = {
  readonly reply: CommentNode;
  readonly storyId: number;
  readonly storyTitle: string;
  readonly parentId: number;
  readonly parentKind: "story" | "comment";
  readonly parentExcerpt: string;
};

export type UserActivityPage = {
  readonly hits: readonly SearchHit[];
  readonly page: number;
  readonly nbPages: number;
  readonly nbHits: number;
};

export type SummarizedAccountItem = {
  readonly id: number;
  readonly title: string | null;
  readonly url: string | null;
  readonly by: string | null;
  readonly excerpt: string | null;
  readonly storyId: number | null;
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
  type: z.enum(SEARCH_TYPES).default("story"),
  sort: z.enum(SEARCH_SORTS).default("relevance"),
  range: z.enum(SEARCH_RANGES).default("all"),
  author: z.string().trim().max(64).optional(),
  minPoints: z.number().int().min(0).max(100_000).optional(),
  page: z.number().int().min(0).max(50).default(0),
});
export type SearchQueryInput = z.infer<typeof SearchQueryInputSchema>;
