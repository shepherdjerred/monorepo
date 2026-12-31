import { z } from "zod";

const MarketingTrackingEnvSchema = z.object({
  PUBLIC_PINTEREST_TAG_ID: z.string().trim().min(1).optional(),
  PUBLIC_REDDIT_PIXEL_ID: z.string().trim().min(1).optional(),
});

export const CtaLocationSchema = z.enum([
  "navbar",
  "home_hero",
  "home_hero_get_started",
  "home_final_cta",
  "getting-started",
  "docs",
  "whatsnew",
  "discord_bot_hero",
  "discord_bot_final_cta",
  "zoe_compare_hero",
  "zoe_compare_final_cta",
]);

export type CtaLocation = z.infer<typeof CtaLocationSchema>;

const rawPinterestTagId: unknown = import.meta.env["PUBLIC_PINTEREST_TAG_ID"];
const rawRedditPixelId: unknown = import.meta.env["PUBLIC_REDDIT_PIXEL_ID"];

const marketingTrackingEnv = MarketingTrackingEnvSchema.parse({
  PUBLIC_PINTEREST_TAG_ID: rawPinterestTagId,
  PUBLIC_REDDIT_PIXEL_ID: rawRedditPixelId,
});

export const marketingTrackingConfig = {
  pinterestTagId: marketingTrackingEnv.PUBLIC_PINTEREST_TAG_ID,
  redditPixelId: marketingTrackingEnv.PUBLIC_REDDIT_PIXEL_ID,
};
