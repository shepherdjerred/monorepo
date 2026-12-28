import { z } from "zod";
import type { SearchQueryInput } from "@shepherdjerred/orange/shared/types.ts";

export const DETAIL_ITEM_TYPES: Record<
  string,
  "story" | "job" | "poll" | "comment"
> = {
  job: "job",
  poll: "poll",
  comment: "comment",
};

export const RANGE_DAYS: Record<
  Exclude<SearchQueryInput["range"], "all">,
  number
> = {
  "24h": 1,
  week: 7,
  month: 30,
  year: 365,
};

export type AlgoliaRawItem = {
  readonly id: number;
  readonly created_at_i: number;
  readonly type: string;
  readonly author: string | null;
  readonly title: string | null;
  readonly url: string | null;
  readonly text: string | null;
  readonly points: number | null;
  readonly parent_id: number | null;
  readonly story_id: number | null;
  readonly options?: readonly AlgoliaRawItem[] | undefined;
  readonly children?: readonly AlgoliaRawItem[] | undefined;
};

export const AlgoliaRawItemSchema: z.ZodType<AlgoliaRawItem> = z.lazy(() =>
  z.object({
    id: z.number().int().positive(),
    created_at_i: z.number().int().nonnegative(),
    type: z.string(),
    author: z.string().nullable(),
    title: z.string().nullable(),
    url: z.string().nullable(),
    text: z.string().nullable(),
    points: z.number().int().nullable(),
    parent_id: z.number().int().positive().nullable(),
    story_id: z.number().int().positive().nullable(),
    options: z.array(AlgoliaRawItemSchema).optional(),
    children: z.array(AlgoliaRawItemSchema).optional(),
  }),
);

export const AlgoliaSearchHitSchema = z.object({
  objectID: z.string().min(1),
  title: z.string().nullable().optional(),
  story_title: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  story_url: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  points: z.number().int().nullable().optional(),
  num_comments: z.number().int().nullable().optional(),
  created_at_i: z.number().int().nonnegative(),
  story_id: z.number().int().positive().nullable().optional(),
  comment_text: z.string().nullable().optional(),
  story_text: z.string().nullable().optional(),
  _tags: z.array(z.string()).optional(),
});

export const AlgoliaSearchResponseSchema = z.object({
  hits: z.array(AlgoliaSearchHitSchema),
  nbHits: z.number().int().nonnegative(),
  page: z.number().int().nonnegative(),
  nbPages: z.number().int().nonnegative(),
});

export type AlgoliaSearchHitRaw = z.infer<typeof AlgoliaSearchHitSchema>;
