import { zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";

export const INBOX_TABS = ["review", "active", "kept", "archived"] as const;
export type InboxTab = (typeof INBOX_TABS)[number];

/** `/?tab=kept`: the inbox tab; absent or unknown is "Needs review". */
export const inboxSearch = zodSearch({ tab: z.enum(INBOX_TABS) });

/** `/a/<id>?v=2`: the version shown; absent or invalid is the current one. */
export const focusedSearch = zodSearch({
  v: z
    .union([z.string(), z.number()])
    .pipe(z.coerce.number<string | number>().int().positive()),
});

/** `/b/<slug>?view=canvas`: the canvas even when the board launches focused. */
export const boardSearch = zodSearch({ view: z.literal("canvas") });

const SlugParamsSchema = z.object({ slug: z.string() });
const ArtifactParamsSchema = z.object({ artifactId: z.string() });

/** The route's path parameters, validated where a page reads them. */
export function slugOf(params: unknown): string {
  return SlugParamsSchema.parse(params).slug;
}

export function artifactIdOf(params: unknown): string {
  return ArtifactParamsSchema.parse(params).artifactId;
}
