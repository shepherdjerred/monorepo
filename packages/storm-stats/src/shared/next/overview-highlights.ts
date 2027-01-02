/** The Overview's carousel: a short list of true things worth reading. */
import { z } from "zod";
import { OverviewPlayerSchema } from "./overview.ts";
import { WorldIdSchema } from "./worlds.ts";

export const HIGHLIGHTS_API_PATH = "/api/v1/highlights";

/** What a slide shows behind its words. */
export const BackdropSchema = z.discriminatedUnion("kind", [
  /** The season's picture of Spawn. */
  z.strictObject({ kind: z.literal("season") }),
  /** The picture of the Mob Arena, for a run there or a match. */
  z.strictObject({ kind: z.literal("arena") }),
  /** A world's banner, or its picture from above where there is one. */
  z.strictObject({
    kind: z.literal("world"),
    world: WorldIdSchema,
    fromAbove: z.boolean(),
  }),
  /** A town's close-up, or its world's banner until it has one. */
  z.strictObject({
    kind: z.literal("town"),
    name: z.string(),
    world: WorldIdSchema.nullable(),
  }),
]);
export type Backdrop = z.infer<typeof BackdropSchema>;

export const HighlightSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  text: z.string(),
  /**
   * A page of the redesigned site: never `//host`, which leaves it. Browsers
   * drop tabs and newlines before reading an address, so none may hide that.
   */
  href: z.string().regex(/^\/(?![/\\])[^\t\n\r]*$/u),
  action: z.string(),
  backdrop: BackdropSchema,
  /** Whose head it shows, if it is about one person. */
  player: OverviewPlayerSchema.nullable(),
  /** The item it is about, shown in place of the head. */
  item: z
    .string()
    .regex(/^[a-z0-9_]+$/u)
    .nullable(),
});
export type Highlight = z.infer<typeof HighlightSchema>;

export const HighlightsResponseSchema = z.strictObject({
  highlights: z.array(HighlightSchema),
});
export type HighlightsResponse = z.infer<typeof HighlightsResponseSchema>;
