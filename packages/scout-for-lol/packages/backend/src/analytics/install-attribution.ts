/**
 * Marketing → install attribution.
 *
 * A single-use token minted by /api/discord/install rides Discord's OAuth
 * `state` parameter through the bot-install round trip and comes back to
 * /app/installed, which posts it to the installAttribution.complete mutation.
 * Attribution lands on the `GuildInstall` row and emits one
 * `guild_install_attributed` event against the installation identity.
 *
 * The gateway `guildCreate` usually fires before the browser lands back, but
 * either side can win. Both funnel through {@link tryAttributeInstall}, whose
 * null-guarded `attributedAt` claim guarantees at most one stamp and one
 * event per installation; `attribution_timing` records which side ran second
 * and therefore completed the join.
 */

import { z } from "zod";
import type { DiscordAccountId, DiscordGuildId } from "@scout-for-lol/data";
import {
  prisma,
  type Db,
  type ExtendedPrismaClient,
} from "#src/database/index.ts";
import { createLogger } from "#src/logger.ts";
import { getErrorMessage } from "#src/utils/errors.ts";
import {
  getProductAnalytics,
  type AttributionSurface,
  type AttributionTiming,
  type ProductAnalytics,
} from "#src/analytics/product-analytics.ts";

const logger = createLogger("install-attribution");

export const AttributionSurfaceSchema = z.enum([
  "guild_picker",
  "marketing_home",
  "onboarding_wizard",
]);

/** How long the Discord round trip itself may take. */
export const INSTALL_ATTRIBUTION_TOKEN_TTL_MS = 15 * 60 * 1000;
export const INSTALL_TOUCH_TTL_MS = 30 * 60 * 1000;
/** Maximum age for first-touch pre-login entry attribution carried across OAuth. */
export const INSTALL_ENTRY_ATTRIBUTION_TTL_MS = 24 * 60 * 60 * 1000;

const ATTRIBUTION_TOKEN_REGEX = /^[a-z0-9._-]+$/u;
const REFERRER_DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const IP_LITERAL_REGEX = /^\d+(?:\.\d+)+$/u;
const MAX_ATTRIBUTION_TOKEN_LENGTH = 64;
const MAX_REFERRER_DOMAIN_LENGTH = 100;

export function sanitizeInstallAttributionToken(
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

const IGNORED_REFERRER_ROOTS = [
  "scout-for-lol.com",
  "discord.com",
  "discordapp.com",
] as const;

function isIgnoredReferrerDomain(candidate: string): boolean {
  if (candidate === "localhost") return true;
  return IGNORED_REFERRER_ROOTS.some(
    (root) => candidate === root || candidate.endsWith(`.${root}`),
  );
}

export function sanitizeInstallReferrerDomain(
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

export const InstallTouchSchema = z.object({
  source: z.literal("pinterest").optional(),
  observedAt: z.number().int().nonnegative(),
  entryReferrerDomain: z.string().max(256).optional(),
  utmSource: z.string().max(256).optional(),
  utmMedium: z.string().max(256).optional(),
  utmCampaign: z.string().max(256).optional(),
});

type ResolvedInstallAttribution = {
  entryReferrerDomain?: string | undefined;
  utmSource?: string | undefined;
  utmMedium?: string | undefined;
  utmCampaign?: string | undefined;
  pinterestAttributionVersion?: 1 | undefined;
};
/**
 * How long a consumed token waits for the gateway. Much longer than the TTL:
 * the TTL bounds the browser round trip, this bounds a delayed `guildCreate`
 * (shard reconnect, Discord outage). Attribution lost beyond it is bounded
 * and visible as consumed-but-unreconciled rows.
 */
const RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * The install must postdate the token (minus clock slack), so authorizing
 * into a guild that already had Scout — guildCreate case 3, which emits no
 * `guild_installed` — cannot fabricate an attribution.
 */
const INSTALL_FRESHNESS_SLACK_MS = 2 * 60 * 1000;
/** Dead tokens are pruned opportunistically on mint; no cron needed. */
const TOKEN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

type AttributionOptions = {
  db?: ExtendedPrismaClient;
  analytics?: ProductAnalytics;
  now?: Date;
};

type AttributionRestorationOptions = {
  db?: Pick<ExtendedPrismaClient, "installAttributionToken">;
};

function randomToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Mint and persist a fresh install-attribution token for the signed-in user,
 * pruning long-dead rows while we are here (best-effort).
 */
export async function mintInstallAttributionToken(
  input: { discordId: DiscordAccountId; surface: AttributionSurface },
  options?: AttributionOptions,
): Promise<string> {
  const db = options?.db ?? prisma;
  const now = options?.now ?? new Date();
  const token = randomToken();
  await db.installAttributionToken.create({
    data: {
      token,
      discordId: input.discordId,
      surface: input.surface,
      createdAt: now,
      expiresAt: new Date(now.getTime() + INSTALL_ATTRIBUTION_TOKEN_TTL_MS),
    },
  });
  try {
    await db.installAttributionToken.deleteMany({
      where: {
        expiresAt: { lt: new Date(now.getTime() - TOKEN_RETENTION_MS) },
      },
    });
  } catch (error) {
    logger.warn(
      "Failed to prune expired install-attribution tokens",
      getErrorMessage(error),
    );
  }
  return token;
}

type AttributeResult = "attributed" | "already_installed" | "missing";

/**
 * Claim attribution onto the guild's current installation, if this token may
 * name it. The `attributedAt: null` guard makes the mutation-vs-gateway race
 * emit at most one event.
 */
async function tryAttributeInstall(params: {
  db: ExtendedPrismaClient;
  analytics: ProductAnalytics;
  serverId: DiscordGuildId;
  tokenConsumedAt: Date;
  tokenCreatedAt: Date;
  surface: AttributionSurface;
  timing: AttributionTiming;
  attribution: ResolvedInstallAttribution | undefined;
  now: Date;
}): Promise<AttributeResult> {
  const result = await params.db.$transaction(async (db) => {
    const install = await db.guildInstall.findUnique({
      where: { serverId: params.serverId },
      select: {
        id: true,
        serverId: true,
        analyticsInstallationId: true,
        analyticsLifecycleTracked: true,
        installedAt: true,
        removedAt: true,
      },
    });
    if (install?.removedAt !== null) {
      return { outcome: "missing" } as const;
    }
    // A row recovered from an already-connected guild authorizes the dashboard,
    // but it has no reliable installation lifecycle to attribute.
    if (!install.analyticsLifecycleTracked) {
      return { outcome: "already_installed" } as const;
    }
    if (
      install.installedAt.getTime() <
      params.tokenCreatedAt.getTime() - INSTALL_FRESHNESS_SLACK_MS
    ) {
      return { outcome: "already_installed" } as const;
    }

    const claim = await db.guildInstall.updateMany({
      where: {
        id: install.id,
        analyticsInstallationId: install.analyticsInstallationId,
        attributedAt: null,
      },
      data: { attributedAt: params.now, attributionSurface: params.surface },
    });
    if (claim.count !== 1) {
      return { outcome: "already_installed" } as const;
    }

    // Once this installation owns attribution, retire every consumed token for
    // the guild. A historical handoff can restore an older token beside a newer
    // pending one; leaving either behind could attribute a later reinstall.
    await db.installAttributionToken.updateMany({
      where: {
        guildId: params.serverId,
        consumedAt: { not: null, lte: params.tokenConsumedAt },
        reconciledAt: null,
      },
      data: { reconciledAt: params.now },
    });
    return { outcome: "attributed", install } as const;
  });
  if (result.outcome !== "attributed") {
    return result.outcome;
  }

  params.analytics.capture(result.install, {
    event: "guild_install_attributed",
    properties: {
      attribution_surface: params.surface,
      attribution_timing: params.timing,
      ...(params.attribution?.entryReferrerDomain === undefined
        ? {}
        : { entry_referrer_domain: params.attribution.entryReferrerDomain }),
      ...(params.attribution?.utmSource === undefined
        ? {}
        : { utm_source: params.attribution.utmSource }),
      ...(params.attribution?.utmMedium === undefined
        ? {}
        : { utm_medium: params.attribution.utmMedium }),
      ...(params.attribution?.utmCampaign === undefined
        ? {}
        : { utm_campaign: params.attribution.utmCampaign }),
      ...(params.attribution?.pinterestAttributionVersion === undefined
        ? {}
        : {
            pinterest_attribution_version:
              params.attribution.pinterestAttributionVersion,
          }),
    },
  });
  return "attributed";
}

export type CompleteInstallAttributionResult =
  | { outcome: "invalid" }
  | { outcome: "cancelled" }
  | {
      outcome: "attributed" | "already_installed" | "pending";
      guildId: DiscordGuildId;
      surface: AttributionSurface;
    };

function resolveTouchAttribution(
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
  const entryReferrerDomain = sanitizeInstallReferrerDomain(
    touch.entryReferrerDomain,
  );
  const utmSource = pinterestFresh
    ? "pinterest"
    : sanitizeInstallAttributionToken(touch.utmSource);
  const utmMedium = sanitizeInstallAttributionToken(touch.utmMedium);
  const utmCampaign = sanitizeInstallAttributionToken(touch.utmCampaign);

  if (
    entryReferrerDomain === undefined &&
    utmSource === undefined &&
    utmMedium === undefined &&
    utmCampaign === undefined &&
    !pinterestFresh
  ) {
    return undefined;
  }

  return {
    entryReferrerDomain,
    utmSource,
    utmMedium,
    utmCampaign,
    ...(pinterestFresh ? { pinterestAttributionVersion: 1 as const } : {}),
  };
}

/**
 * Consume the token the browser brought back from Discord and, when the
 * gateway has already created the `GuildInstall` row, complete the join.
 * Bad tokens return outcomes rather than throwing so the landing page can
 * degrade to neutral copy.
 */
export async function completeInstallAttribution(
  input: {
    state: string;
    guildId: DiscordGuildId | undefined;
    discordId: DiscordAccountId;
    touch?: z.infer<typeof InstallTouchSchema> | undefined;
  },
  options?: AttributionOptions,
): Promise<CompleteInstallAttributionResult> {
  const db = options?.db ?? prisma;
  const analytics = options?.analytics ?? getProductAnalytics();
  const now = options?.now ?? new Date();
  const attribution = resolveTouchAttribution(input.touch, now);

  // Single-use claim: expired, replayed, forged, and wrong-user tokens all
  // fail this WHERE clause and are indistinguishable to the caller.
  const claim = await db.installAttributionToken.updateMany({
    where: {
      token: input.state,
      discordId: input.discordId,
      consumedAt: null,
      expiresAt: { gt: now },
    },
    data: { consumedAt: now, guildId: input.guildId ?? null },
  });
  if (claim.count !== 1) {
    return { outcome: "invalid" };
  }

  const token = await db.installAttributionToken.findUnique({
    where: { token: input.state },
  });
  const surface = AttributionSurfaceSchema.safeParse(token?.surface);
  if (token?.consumedAt == null || !surface.success) {
    return { outcome: "invalid" };
  }
  if (input.guildId === undefined) {
    // The user backed out on Discord; the token is burned either way.
    return { outcome: "cancelled" };
  }

  const result = await tryAttributeInstall({
    db,
    analytics,
    serverId: input.guildId,
    tokenConsumedAt: token.consumedAt,
    tokenCreatedAt: token.createdAt,
    surface: surface.data,
    timing: "after_gateway",
    attribution,
    now,
  });
  return {
    outcome: result === "missing" ? "pending" : result,
    guildId: input.guildId,
    surface: surface.data,
  };
}

/**
 * Gateway-side reconciliation, called from `saveGuildInstall` after a real
 * install transition. Completes the newest pending token for this guild, if
 * the browser beat the gateway. Best-effort: attribution must never fail
 * install handling.
 */
export async function reconcilePendingInstallAttribution(
  serverId: DiscordGuildId,
  options?: AttributionOptions,
): Promise<void> {
  try {
    const db = options?.db ?? prisma;
    const analytics = options?.analytics ?? getProductAnalytics();
    const now = options?.now ?? new Date();

    const token = await db.installAttributionToken.findFirst({
      where: {
        guildId: serverId,
        consumedAt: { not: null },
        reconciledAt: null,
        createdAt: { gt: new Date(now.getTime() - RECONCILE_WINDOW_MS) },
      },
      orderBy: { createdAt: "desc" },
    });
    if (token?.consumedAt == null) {
      return;
    }
    const surface = AttributionSurfaceSchema.safeParse(token.surface);
    if (!surface.success) {
      return;
    }
    await tryAttributeInstall({
      db,
      analytics,
      serverId,
      tokenConsumedAt: token.consumedAt,
      tokenCreatedAt: token.createdAt,
      surface: surface.data,
      timing: "before_gateway",
      // The browser is gone, so current privacy preferences cannot be checked.
      attribution: undefined,
      now,
    });
  } catch (error) {
    logger.error(
      "Failed to reconcile pending install attribution",
      getErrorMessage(error),
    );
  }
}

export type RetiredInstallAttribution = {
  /** The newest retired token that may be restored for an exact handoff. */
  readonly tokenIds: number[];
  readonly retiredAt: Date;
};

/**
 * Retire pending tokens using an existing transaction. Startup recovery uses
 * this so the provisional install generation and its token retirement commit
 * or roll back together.
 */
export async function retirePendingInstallAttributionInTransaction(
  serverId: DiscordGuildId,
  db: Pick<Db, "installAttributionToken">,
  retiredAt = new Date(),
): Promise<RetiredInstallAttribution> {
  const candidates = await db.installAttributionToken.findMany({
    where: {
      guildId: serverId,
      consumedAt: { not: null },
      reconciledAt: null,
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  const candidateIds = candidates.map((token) => token.id);
  if (candidateIds.length === 0) {
    return { tokenIds: [], retiredAt };
  }
  await db.installAttributionToken.updateMany({
    where: { id: { in: candidateIds }, reconciledAt: null },
    data: { reconciledAt: retiredAt },
  });
  const newestCandidate = candidates[0];
  if (newestCandidate === undefined) {
    return { tokenIds: [], retiredAt };
  }
  const retiredNewest = await db.installAttributionToken.findFirst({
    where: { id: newestCandidate.id, reconciledAt: retiredAt },
    select: { id: true },
  });
  return {
    tokenIds: retiredNewest === null ? [] : [retiredNewest.id],
    retiredAt,
  };
}

/** Retire consumed browser tokens when startup recovers an old install. */
export async function retirePendingInstallAttribution(
  serverId: DiscordGuildId,
  options?: AttributionOptions,
): Promise<RetiredInstallAttribution> {
  const db = options?.db ?? prisma;
  const retiredAt = options?.now ?? new Date();
  return await db.$transaction((tx) =>
    retirePendingInstallAttributionInTransaction(serverId, tx, retiredAt),
  );
}

/**
 * Undo one exact historical retirement when that startup snapshot is replaced
 * by a real guild join before its reconciliation task finishes.
 */
export async function restoreRetiredInstallAttribution(
  retirement: RetiredInstallAttribution,
  options?: AttributionRestorationOptions,
): Promise<void> {
  if (retirement.tokenIds.length === 0) {
    return;
  }
  const db = options?.db ?? prisma;
  await db.installAttributionToken.updateMany({
    where: {
      id: { in: retirement.tokenIds },
      reconciledAt: retirement.retiredAt,
    },
    data: { reconciledAt: null },
  });
}
