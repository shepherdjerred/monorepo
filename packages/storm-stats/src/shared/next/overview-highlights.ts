/** The Overview's carousel: a short list of true things worth reading. */
import { z } from "zod";
import { OverviewPlayerSchema } from "./overview.ts";

export const HIGHLIGHTS_API_PATH = "/api/v1/highlights";

export const HighlightSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  text: z.string(),
  /** A page of the redesigned site: never `//host`, which leaves it. */
  href: z.string().regex(/^\/(?![/\\])/u),
  action: z.string(),
  /** Whose head it shows, if it is about one person. */
  player: OverviewPlayerSchema.nullable(),
});
export type Highlight = z.infer<typeof HighlightSchema>;

export const HighlightsResponseSchema = z.strictObject({
  highlights: z.array(HighlightSchema),
});
export type HighlightsResponse = z.infer<typeof HighlightsResponseSchema>;
