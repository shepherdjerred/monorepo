import type {
  FeedKind,
  RichTextBlock,
  SearchHit,
  SearchQueryInput,
} from "@shepherdjerred/orange/shared/types.ts";

export type UpstreamStory = {
  readonly id: number;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly score: number;
  readonly descendants: number;
  readonly time: number; // Unix seconds
  readonly itemType: "story" | "job" | "poll";
  readonly dead: boolean;
  readonly textBlocks: readonly RichTextBlock[];
};

export type UpstreamComment = {
  readonly id: number;
  readonly parentId: number;
  readonly by: string | null;
  readonly time: number;
  readonly blocks: readonly RichTextBlock[];
  readonly deleted: boolean;
  readonly dead: boolean;
  readonly children: readonly UpstreamComment[];
};

export type UpstreamItemDetail = {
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
  readonly comments: readonly UpstreamComment[];
  readonly source: "algolia" | "firebase" | "fixture";
};

export type UpstreamSearchHit = Omit<SearchHit, "authorNote">;

export type UpstreamSearchResult = {
  readonly hits: readonly UpstreamSearchHit[];
  readonly nbHits: number;
  readonly page: number;
  readonly nbPages: number;
};

export type UpstreamUserProfile = {
  readonly username: string;
  readonly karma: number;
  readonly created: number;
  readonly aboutBlocks: readonly RichTextBlock[];
  readonly recentStories: readonly UpstreamSearchHit[];
  readonly recentComments: readonly UpstreamSearchHit[];
};

export type UpstreamFeedPage = {
  readonly items: readonly UpstreamStory[];
  readonly totalIds: number;
  readonly page: number;
  readonly hasMore: boolean;
};

/** Enough to list an item without opening it. */
export type UpstreamItemSummary = {
  readonly id: number;
  /** A comment has the title of its story. */
  readonly title: string;
  readonly url: string | null;
  readonly by: string;
  /** The start of a comment's text. Null for stories. */
  readonly excerpt: string | null;
};

export type HnUpstream = {
  readonly getFeedPage: (
    kind: FeedKind,
    page: number,
    pageSize: number,
  ) => Promise<UpstreamFeedPage>;
  readonly getTopStoryIds: (limit: number) => Promise<readonly number[]>;
  readonly getStoriesByIds: (
    ids: readonly number[],
  ) => Promise<readonly UpstreamStory[]>;
  readonly getItemDetail: (
    itemId: number,
  ) => Promise<UpstreamItemDetail | null>;
  /** Leaves out items that are deleted or unknown. */
  readonly getItemSummaries: (
    ids: readonly number[],
  ) => Promise<readonly UpstreamItemSummary[]>;
  readonly getUserProfile: (
    username: string,
  ) => Promise<UpstreamUserProfile | null>;
  readonly search: (input: SearchQueryInput) => Promise<UpstreamSearchResult>;
  readonly getFrontPageByDate: (
    dayIso: string,
    page: number,
  ) => Promise<UpstreamFeedPage>;
  /** The highest-scoring stories submitted on a UTC day. */
  readonly getTopStoriesByDay: (
    dayIso: string,
    limit: number,
  ) => Promise<readonly UpstreamStory[]>;
  /** Loads a newer copy of a thread, so the next reader does not wait. */
  readonly refreshItemCache: (itemId: number) => Promise<void>;
  readonly invalidateItemCache: (itemId: number) => void;
};
