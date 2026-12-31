import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import type { Environment } from "#src/configuration.ts";
import configuration from "#src/configuration.ts";
import {
  exploreGuildAllowlist,
  isDynamicConfigReady,
} from "#src/config/dynamic.ts";
import {
  eligibleConsumerGuildIds,
  resolveConsumerAccess,
} from "#src/consumer/access.ts";
import { resolveViewerScope } from "#src/consumer/viewer/resolve-viewer.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import {
  requireViewerGuilds,
  viewerGuildIds,
  type ViewerScope,
} from "#src/lib/viewer/scope.ts";
import { accessRefused } from "#src/trpc/access-refusal.ts";

/**
 * Access control for explore.
 *
 * Explore reads every match Scout has ingested, so server administrators do
 * not grant access to the lake. Beta uses an operator-managed guild allowlist.
 * Production admits signed-in users who share at least one guild with the
 * production bot. `scout_solo_access_enabled` also admits people who share
 * none, who ask as themselves and spend their own allowance.
 */

export function exploreAllowlist(): string[] {
  // Reads the dynamic snapshot once startup has initialized it, and the
  // env-derived configuration before that. Both produce the same value until
  // someone creates the `explore-guild-allowlist` flag, so this is a no-op
  // migration; the fallback exists because this function is called from guild
  // command registration, where an empty array would UNREGISTER `/scout`
  // rather than merely disable it.
  const source = isDynamicConfigReady()
    ? exploreGuildAllowlist()
    : configuration.exploreGuildAllowlist;
  return source
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function isExploreConfigured(): boolean {
  return configuration.environment === "prod" || exploreAllowlist().length > 0;
}

/** Whether Discord Explore is enabled in this exact guild right now. */
export function isExploreGuildAllowed(guildId: DiscordGuildId): boolean {
  return (
    configuration.environment === "prod" || exploreAllowlist().includes(guildId)
  );
}

/** Guilds that receive beta's guild-scoped `/scout` registration. */
export function exploreGuildCommandGuildIds(): string[] {
  return configuration.environment === "prod" ? [] : exploreAllowlist();
}

export function eligibleExploreGuildIds(
  allowedGuildIds: Iterable<string>,
  userGuildIds: DiscordGuildId[],
): DiscordGuildId[] {
  return eligibleConsumerGuildIds(allowedGuildIds, userGuildIds);
}

export type ExploreAccessResult = ReturnType<typeof resolveConsumerAccess>;

export function resolveExploreAccess(
  environment: Environment,
  allowlist: string[],
  userGuildIds: DiscordGuildId[],
  connectedGuildIds: Iterable<string> | undefined,
): ExploreAccessResult {
  return resolveConsumerAccess(
    environment,
    allowlist,
    userGuildIds,
    connectedGuildIds,
  );
}

/**
 * The access decision itself, separated from fetching the user's servers so
 * it can be tested without a Discord double.
 *
 * An empty allowlist denies rather than admits: this is the whole gate, so
 * "not configured" has to mean "nobody", never "everybody".
 */
export function isExploreAllowed(
  allowlist: string[],
  userGuildIds: DiscordGuildId[],
): boolean {
  return eligibleExploreGuildIds(allowlist, userGuildIds).length > 0;
}

/**
 * Who may use Explore, and as whom: someone who shares an eligible server for
 * this stage, or shares none and has solo access.
 *
 * Reading one's own chats needs no more than this. A Discord outage still
 * admits someone with solo access, with their servers unavailable; it never
 * answers FORBIDDEN, which would tell them something untrue.
 */
export async function assertExploreViewer(
  user: AccountUser,
): Promise<ViewerScope> {
  const allowlist = exploreAllowlist();
  const production = configuration.environment === "prod";
  if (!production && allowlist.length === 0) {
    throw accessRefused("feature_disabled", "Explore is not enabled.");
  }
  const resolution = await resolveViewerScope(user, allowlist);
  if (resolution.kind === "unavailable") {
    throw accessRefused(
      "servers_unavailable",
      "Scout could not verify its connected servers.",
    );
  }
  if (resolution.kind === "forbidden") {
    throw accessRefused(
      "no_shared_server",
      production
        ? "Join a server that uses Scout to access Explore."
        : "Explore is currently limited to a few servers.",
    );
  }
  return resolution.viewer;
}

/** Someone asking a question: what it reads, and which allowance pays. */
export type ExploreCaller = {
  readonly identity: ExploreRateLimitIdentity;
  /**
   * Their eligible servers, which double as the scope for alias resolution:
   * `player('…')` resolves a Scout alias from per-server data, so it must
   * answer only for servers this person belongs to.
   */
  readonly guildIds: DiscordGuildId[];
};

/**
 * The caller for a new question. While their servers are unknown, so is which
 * allowance they draw from, and guessing would let an outage hand someone the
 * other one. They are asked to try again.
 */
export function exploreCallerOf(viewer: ViewerScope): ExploreCaller {
  if (viewer.servers.state === "unavailable") throw viewer.servers.error;
  return {
    identity: {
      userId: viewer.accountId,
      pool: viewer.audience === "server" ? "server" : "solo",
    },
    guildIds: viewerGuildIds(viewer),
  };
}

export async function assertExploreCaller(
  user: AccountUser,
): Promise<ExploreCaller> {
  return exploreCallerOf(await assertExploreViewer(user));
}

/** The eligible servers of someone doing something only a server has. */
export async function assertExploreServers(
  user: AccountUser,
): Promise<DiscordGuildId[]> {
  return requireViewerGuilds(await assertExploreViewer(user)).map(
    (guild) => guild.id,
  );
}
