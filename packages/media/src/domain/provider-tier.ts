import { z } from "zod";

export const ProviderTierSchema = z.enum(["preferred", "standard", "fallback"]);
export type ProviderTier = z.infer<typeof ProviderTierSchema>;

const AVISTAZ_FAMILY = new Set([
  "privatehd",
  "avistaz",
  "animez",
  "cinemaz",
  "exoticaz",
]);

const PUBLIC_FALLBACK_TRACKERS = new Set([
  "1337x",
  "nyaa",
  "nyaasi",
  "yts",
  "eztv",
  "torrentgalaxy",
  "knaben",
  "thepiratebay",
  "piratebay",
  "magnetdownload",
  "limetorrents",
  "solidtorrents",
  "bitsearch",
]);

const DISPLAY_NAMES: Readonly<Record<string, string>> = {
  privatehd: "PrivateHD",
  avistaz: "AvistaZ",
  animez: "AnimeZ",
  cinemaz: "CinemaZ",
  exoticaz: "ExoticaZ",
  knaben: "Knaben",
  thepiratebay: "The Pirate Bay",
  magnetdownload: "MagnetDownload",
  opensubtitles: "OpenSubtitles",
  assrt: "ASSRT",
  subhd: "SubHD",
  zimuku: "Zimuku",
  subf2m: "Subf2m",
};

function normalizeProviderKey(providerNameOrKind: string): string {
  return providerNameOrKind
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, "");
}

/**
 * Classifies a torrent provider into a ranking tier:
 * - `"preferred"`: AvistaZ family trackers (`privatehd`, `avistaz`, `animez`, `cinemaz`, `exoticaz`)
 * - `"fallback"`: public trackers (`knaben`, `thepiratebay`, `magnetdownload`, `1337x`, `nyaa`, `yts`, `eztv`, `torrentgalaxy`, etc.)
 * - `"standard"`: other private trackers
 */
export function providerTier(providerNameOrKind: string): ProviderTier {
  const key = normalizeProviderKey(providerNameOrKind);
  if (AVISTAZ_FAMILY.has(key)) return "preferred";
  if (PUBLIC_FALLBACK_TRACKERS.has(key)) return "fallback";
  return "standard";
}

/**
 * Default search and tie-break priority (lower runs and wins first):
 * - AvistaZ family (`"preferred"`): `10`
 * - Other private trackers (`"standard"`): `20`
 * - Public trackers (`"fallback"`): `30`
 */
export function defaultProviderPriority(providerNameOrKind: string): number {
  const tier = providerTier(providerNameOrKind);
  if (tier === "preferred") return 10;
  if (tier === "standard") return 20;
  return 30;
}

/**
 * Deterministic score bonus applied during candidate comparison so AvistaZ-family
 * releases win cleanly over equal-or-close public releases without overriding
 * TRaSH quality tiers or meaningful Custom Format score differences.
 */
export function providerTierBonus(tier: ProviderTier): number {
  if (tier === "preferred") return 15;
  if (tier === "standard") return 5;
  return 0;
}

export function providerDisplayName(providerId: string): string {
  const key = normalizeProviderKey(providerId);
  return DISPLAY_NAMES[key] ?? providerId;
}

const ConfiguredPrioritySchema = z
  .object({
    selection: z
      .object({
        priority: z.number().int().min(1).max(50),
      })
      .optional(),
  })
  .loose();

/** Returns the configured priority if set, otherwise the tier-derived default. */
export function effectiveProviderPriority(provider: {
  id: string;
  configuration?: unknown;
}): number {
  const parsed = ConfiguredPrioritySchema.safeParse(provider.configuration);
  return (
    parsed.data?.selection?.priority ?? defaultProviderPriority(provider.id)
  );
}

/** Orders providers by ascending priority (AvistaZ family first by default), then id. */
export function sortProvidersByPriority<
  T extends { id: string; configuration?: unknown },
>(providers: readonly T[]): T[] {
  return [...providers].sort(
    (left, right) =>
      effectiveProviderPriority(left) - effectiveProviderPriority(right) ||
      left.id.localeCompare(right.id),
  );
}
