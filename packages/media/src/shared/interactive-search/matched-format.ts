import { z } from "zod";

export const MatchedFormatSchema = z.object({
  name: z.string(),
  score: z.number(),
});
