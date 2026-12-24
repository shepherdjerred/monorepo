import { z } from "zod";

export const GitHubRepoSchema = z.object({
  full_name: z.string(),
  description: z.string().nullable().optional(),
  topics: z.array(z.string()).optional(),
  language: z.string().nullable().optional(),
  stargazers_count: z.number().optional(),
  default_branch: z.string().optional(),
  html_url: z.string().optional(),
});

export const YouTubeOembedSchema = z.object({
  title: z.string().min(1),
  author_name: z.string().optional(),
  provider_name: z.string().optional(),
});

export const WikipediaSummarySchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  extract: z.string().optional(),
  content_urls: z
    .object({
      desktop: z.object({ page: z.string().optional() }).optional(),
    })
    .optional(),
});

export const RedditPostDataSchema = z.object({
  title: z.string().optional(),
  subreddit: z.string().optional(),
  author: z.string().optional(),
  selftext: z.string().optional(),
  score: z.number().optional(),
  permalink: z.string().optional(),
});

export const RedditCommentDataSchema = z.object({
  body: z.string().optional(),
  author: z.string().optional(),
});

export const RedditListingSchema = z.array(
  z.object({
    data: z
      .object({
        children: z
          .array(z.object({ data: z.unknown().optional() }))
          .optional(),
      })
      .optional(),
  }),
);

export const WaybackAvailableSchema = z.object({
  archived_snapshots: z
    .object({
      closest: z
        .object({
          available: z.boolean().optional(),
          url: z.string().optional(),
          status: z.string().optional(),
          timestamp: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});
