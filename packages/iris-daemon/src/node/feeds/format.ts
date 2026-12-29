import { z } from "zod";

export const EntryViewSchema = z.enum([
  "unread",
  "all",
  "starred",
  "auto-read",
]);

const CategorySchema = z.object({
  id: z.number(),
  label: z.string(),
  unreadCount: z.number(),
  feedCount: z.number(),
});

export const SummaryDataSchema = z.object({
  views: z.object({
    unread: z.number(),
    all: z.number(),
    starred: z.number(),
    autoRead: z.number(),
  }),
  categories: z.array(CategorySchema),
  stats: z.object({
    totalFeeds: z.number(),
    codeFeeds: z.number(),
    userFeeds: z.number(),
    failingFeeds: z.number(),
    lastPolledAt: z.number().nullable(),
  }),
});

export const FeedItemSchema = z.object({
  id: z.number(),
  title: z.string(),
  category: z.string(),
  unreadCount: z.number(),
  consecutiveFailures: z.number(),
  lastStatus: z.number().nullable().optional(),
  lastError: z.string().nullable().optional(),
});

export const FeedsListDataSchema = z.object({
  feeds: z.array(FeedItemSchema),
  categories: z.array(CategorySchema).optional(),
});

const EntryItemSchema = z.object({
  id: z.number(),
  title: z.string(),
  url: z.string(),
  publishedAt: z.number(),
  isRead: z.boolean(),
  isStarred: z.boolean(),
  feed: z.object({ id: z.number(), title: z.string(), category: z.string() }),
});

export const EntriesDataSchema = z.object({
  items: z.array(EntryItemSchema),
  totalMatching: z.number(),
  nextCursor: z.number().nullable(),
});

export const UpdatedDataSchema = z.object({ updated: z.number() });

export const PollSummarySchema = z.object({
  skippedByFlag: z.boolean(),
  polled: z.number(),
  notModified: z.number(),
  updated: z.number(),
  failed: z.number(),
  backedOff: z.number(),
  newEntries: z.number(),
  autoReadEntries: z.number(),
  durationMs: z.number(),
});

export const TrpcEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }).optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

function formatEpoch(epoch: number | null, dateOnly: boolean): string {
  if (epoch === null) return "never";
  const iso = new Date(epoch > 1e12 ? epoch : epoch * 1000).toISOString();
  return dateOnly ? iso.slice(0, 10) : iso;
}

export function formatFeedsSummary(
  data: z.infer<typeof SummaryDataSchema>,
): string {
  const { views, stats, categories } = data;
  const lines = [
    `Feeds Summary: unread=${String(views.unread)} starred=${String(views.starred)} all=${String(views.all)} auto-read=${String(views.autoRead)}`,
    `Health: ${String(stats.totalFeeds)} feeds (${String(stats.codeFeeds)} code, ${String(stats.userFeeds)} user, ${String(stats.failingFeeds)} failing) | last polled: ${formatEpoch(stats.lastPolledAt, false)}`,
  ];
  if (categories.length > 0) {
    lines.push(
      "Categories:",
      ...categories.map(
        (c) =>
          `  - ${c.label}: ${String(c.unreadCount)} unread (${String(c.feedCount)} feeds)`,
      ),
    );
  }
  return lines.join("\n");
}

export function formatFeedList(
  feeds: readonly z.infer<typeof FeedItemSchema>[],
  failingOnly: boolean,
): string {
  if (feeds.length === 0) {
    return failingOnly ? "No failing feeds." : "No feeds found.";
  }
  return feeds
    .map((f) => {
      const errDetail =
        f.lastError ??
        (f.lastStatus !== undefined && f.lastStatus !== null
          ? `HTTP ${String(f.lastStatus)}`
          : "unknown error");
      const status =
        f.consecutiveFailures > 0
          ? ` [FAILING x${String(f.consecutiveFailures)}: ${errDetail}]`
          : "";
      return `#${String(f.id)} [${f.category}] ${f.title} — ${String(f.unreadCount)} unread${status}`;
    })
    .join("\n");
}

export function formatFeedEntries(
  data: z.infer<typeof EntriesDataSchema>,
): string {
  const suffix =
    data.nextCursor === null
      ? ""
      : ` (next cursor: ${String(data.nextCursor)})`;
  const lines = [
    `Entries: ${String(data.items.length)} shown of ${String(data.totalMatching)} matching${suffix}`,
  ];
  for (const item of data.items) {
    const tag = `${item.isRead ? "read" : "unread"}${item.isStarred ? " ★" : ""}`;
    lines.push(
      `#${String(item.id)} [${tag}] ${formatEpoch(item.publishedAt, true)} | ${item.feed.title} — ${item.title}`,
      `  ${item.url}`,
    );
  }
  return lines.join("\n");
}
