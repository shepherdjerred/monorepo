import { z } from "zod";

const IsoDateTimeSchema = z
  .union([z.date(), z.iso.datetime()])
  .transform((value) => (value instanceof Date ? value.toISOString() : value));

export const VariantTextSchema = z.string().trim().max(200);
export const PlexEditionLabelSchema = z.string().trim().max(120);

export const VariantSuggestionSchema = z.object({
  label: z.string().min(1),
  sampleTitle: z.string().min(1),
  releaseCount: z.number().int().positive(),
  trackers: z.array(z.string().min(1)),
  plexEditionLabel: z.string().min(1).nullable().optional(),
});

export const CatalogVariantSuggestionsResponseSchema = z.object({
  kind: z.enum(["movie", "series"]),
  tmdbId: z.number().int().positive(),
  cached: z.boolean(),
  scannedAt: IsoDateTimeSchema,
  suggestions: z.array(VariantSuggestionSchema),
});

export const UpdateUpgradeLockSchema = z.strictObject({
  upgradeLocked: z.boolean(),
});

export const UpgradeLockResponseSchema = z.strictObject({
  mediaId: z.string().min(1),
  upgradeLocked: z.boolean(),
  version: z.number().int().nonnegative(),
});

export type VariantSuggestion = z.output<typeof VariantSuggestionSchema>;
export type CatalogVariantSuggestionsResponse = z.output<
  typeof CatalogVariantSuggestionsResponseSchema
>;
export type UpgradeLockResponse = z.output<typeof UpgradeLockResponseSchema>;

/** Trims and collapses whitespace; returns null for blank input. */
export function normalizeOptionalVariant(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const collapsed = value.trim().replaceAll(/\s+/gu, " ");
  return collapsed.length === 0 ? null : collapsed;
}

/**
 * Strips filesystem- and Plex-marker-unsafe characters from an edition label.
 * Keeps readable punctuation such as hyphens, spaces, periods, and apostrophes.
 */
export function sanitizePlexEditionLabel(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = value
    .replaceAll(/[{}<>:"/\\|?*\p{Cc}]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 80);
  return cleaned.length === 0 ? null : cleaned;
}

/** Formats the Plex `{edition-<Label>}` suffix, or an empty string when unset. */
export function formatPlexEditionTag(label: string | null | undefined): string {
  const sanitized = sanitizePlexEditionLabel(label);
  return sanitized === null ? "" : ` {edition-${sanitized}}`;
}
