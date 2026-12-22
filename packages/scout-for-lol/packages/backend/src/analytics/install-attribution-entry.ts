import { z } from "zod";
import type {
  AttributionSurface,
  AttributionTiming,
} from "#src/analytics/product-analytics.ts";

const INSTALL_TOUCH_TTL_MS = 30 * 60 * 1000;
/** Maximum age for first-touch pre-login entry attribution carried across OAuth. */
const INSTALL_ENTRY_ATTRIBUTION_TTL_MS = 24 * 60 * 60 * 1000;

const ATTRIBUTION_TOKEN_REGEX = /^[a-z0-9._-]+$/u;
const REFERRER_DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const IP_LITERAL_REGEX = /^\d+(?:\.\d+)+$/u;
const MAX_ATTRIBUTION_TOKEN_LENGTH = 64;
const MAX_REFERRER_DOMAIN_LENGTH = 100;

const IGNORED_REFERRER_ROOTS = [
  "scout-for-lol.com",
  "discord.com",
  "discordapp.com",
] as const;

export const InstallTouchSchema = z.object({
  source: z.literal("pinterest").optional(),
  observedAt: z.number().int().nonnegative(),
  entryReferrerDomain: z.string().max(256).optional(),
  utmSource: z.string().max(256).optional(),
  utmMedium: z.string().max(256).optional(),
  utmCampaign: z.string().max(256).optional(),
});

export type ResolvedInstallAttribution = {
  entryReferrerDomain?: string | undefined;
  utmSource?: string | undefined;
  utmMedium?: string | undefined;
  utmCampaign?: string | undefined;
  pinterestAttributionVersion?: 1 | undefined;
};

type GuildInstallAttributedProperties = {
  attribution_surface: AttributionSurface;
  attribution_timing: AttributionTiming;
  entry_referrer_domain?: string | undefined;
  utm_source?: string | undefined;
  utm_medium?: string | undefined;
  utm_campaign?: string | undefined;
  pinterest_attribution_version?: 1 | undefined;
};

function sanitizeInstallAttributionToken(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw
    .trim()
    .toLowerCase()
    .slice(0, MAX_ATTRIBUTION_TOKEN_LENGTH);
  if (normalized.length === 0 || !ATTRIBUTION_TOKEN_REGEX.test(normalized)) {
    return undefined;
  }
  return normalized;
}

function isIgnoredReferrerDomain(candidate: string): boolean {
  if (candidate === "localhost") return true;
  return IGNORED_REFERRER_ROOTS.some(
    (root) => candidate === root || candidate.endsWith(`.${root}`),
  );
}

function sanitizeInstallReferrerDomain(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const urlMatch = /^https?:\/\/([^/?#:]+)/iu.exec(trimmed);
  const candidate = (urlMatch?.[1] ?? trimmed)
    .toLowerCase()
    .replace(/^www\./u, "");
  if (
    candidate.length === 0 ||
    candidate.length > MAX_REFERRER_DOMAIN_LENGTH ||
    IP_LITERAL_REGEX.test(candidate) ||
    !REFERRER_DOMAIN_REGEX.test(candidate) ||
    isIgnoredReferrerDomain(candidate)
  ) {
    return undefined;
  }
  return candidate;
}

function hasAnyResolvedAttribution(
  attribution: ResolvedInstallAttribution,
): boolean {
  return (
    attribution.entryReferrerDomain !== undefined ||
    attribution.utmSource !== undefined ||
    attribution.utmMedium !== undefined ||
    attribution.utmCampaign !== undefined ||
    attribution.pinterestAttributionVersion !== undefined
  );
}

export function resolveTouchAttribution(
  touch: z.infer<typeof InstallTouchSchema> | undefined,
  now: Date,
): ResolvedInstallAttribution | undefined {
  if (touch === undefined || touch.observedAt > now.getTime()) {
    return undefined;
  }
  const ageMs = now.getTime() - touch.observedAt;
  if (ageMs > INSTALL_ENTRY_ATTRIBUTION_TTL_MS) {
    return undefined;
  }

  const pinterestFresh =
    touch.source === "pinterest" && ageMs <= INSTALL_TOUCH_TTL_MS;
  const resolved: ResolvedInstallAttribution = {
    entryReferrerDomain: sanitizeInstallReferrerDomain(
      touch.entryReferrerDomain,
    ),
    utmSource: pinterestFresh
      ? "pinterest"
      : sanitizeInstallAttributionToken(touch.utmSource),
    utmMedium: sanitizeInstallAttributionToken(touch.utmMedium),
    utmCampaign: sanitizeInstallAttributionToken(touch.utmCampaign),
    ...(pinterestFresh ? { pinterestAttributionVersion: 1 as const } : {}),
  };

  return hasAnyResolvedAttribution(resolved) ? resolved : undefined;
}

export function buildInstallAttributionProperties(
  surface: AttributionSurface,
  timing: AttributionTiming,
  attribution: ResolvedInstallAttribution | undefined,
): GuildInstallAttributedProperties {
  const base: GuildInstallAttributedProperties = {
    attribution_surface: surface,
    attribution_timing: timing,
  };
  if (attribution === undefined) {
    return base;
  }
  return {
    ...base,
    ...(attribution.entryReferrerDomain === undefined
      ? {}
      : { entry_referrer_domain: attribution.entryReferrerDomain }),
    ...(attribution.utmSource === undefined
      ? {}
      : { utm_source: attribution.utmSource }),
    ...(attribution.utmMedium === undefined
      ? {}
      : { utm_medium: attribution.utmMedium }),
    ...(attribution.utmCampaign === undefined
      ? {}
      : { utm_campaign: attribution.utmCampaign }),
    ...(attribution.pinterestAttributionVersion === undefined
      ? {}
      : {
          pinterest_attribution_version:
            attribution.pinterestAttributionVersion,
        }),
  };
}
