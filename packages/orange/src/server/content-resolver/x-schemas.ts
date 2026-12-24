import { z } from "zod";

export const FxTwitterAuthorSchema = z.object({
  name: z.string().optional(),
  screen_name: z.string().optional(),
});

export const FxTwitterMediaItemSchema = z.object({
  altText: z.string().nullish(),
  type: z.string().optional(),
});

export const FxTwitterArticleSchema = z.object({
  title: z.string().nullish(),
  preview_text: z.string().nullish(),
  content: z
    .object({
      blocks: z.array(z.object({ text: z.string().optional() })).optional(),
    })
    .nullish(),
});

export const FxTwitterQuoteSchema = z.object({
  text: z.string().optional(),
  author: FxTwitterAuthorSchema.optional(),
});

export const FxTwitterTweetSchema = z.object({
  text: z.string().optional(),
  created_at: z.string().nullish(),
  likes: z.number().nullish(),
  retweets: z.number().nullish(),
  replies: z.number().nullish(),
  replying_to: z.string().nullish(),
  author: FxTwitterAuthorSchema.optional(),
  media: z
    .object({
      all: z.array(FxTwitterMediaItemSchema).optional(),
      photos: z.array(FxTwitterMediaItemSchema).optional(),
      videos: z.array(FxTwitterMediaItemSchema).optional(),
    })
    .nullish(),
  quote: FxTwitterQuoteSchema.nullish(),
  article: FxTwitterArticleSchema.nullish(),
});

export const FxTwitterResponseSchema = z.object({
  code: z.number().optional(),
  tweet: FxTwitterTweetSchema.optional(),
});

export const VxTwitterMediaItemSchema = z.object({
  altText: z.string().nullish(),
  type: z.string().optional(),
});

export const VxTwitterResponseSchema = z.object({
  text: z.string().optional(),
  user_name: z.string().optional(),
  user_screen_name: z.string().optional(),
  date: z.string().nullish(),
  likes: z.number().nullish(),
  retweets: z.number().nullish(),
  replies: z.number().nullish(),
  hasMedia: z.boolean().optional(),
  media_extended: z.array(VxTwitterMediaItemSchema).optional(),
  qrt: z
    .object({
      text: z.string().optional(),
      user_name: z.string().optional(),
      user_screen_name: z.string().optional(),
    })
    .nullish(),
});

export const XOembedResponseSchema = z.object({
  author_name: z.string().optional(),
  author_url: z.string().optional(),
  html: z.string().min(1),
});
