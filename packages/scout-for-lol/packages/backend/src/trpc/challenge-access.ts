import { TRPCError } from "@trpc/server";
import { resolveViewerScope } from "#src/consumer/viewer/resolve-viewer.ts";
import { soloAccessEnabled } from "#src/consumer/viewer/solo-access.ts";
import { asDiscordLinked } from "#src/database/identity/account.ts";
import type { AuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import { exploreAllowlist } from "#src/explore/access.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import {
  resolveAuthorizedChallengeGuildScope,
  resolvePersonalChallengeScope,
} from "#src/progression/challenges/access.ts";
import { accessRefused } from "#src/trpc/access-refusal.ts";
import { requireDiscordUser } from "#src/trpc/discord-link.ts";

type ChallengeAccess = {
  /** Null when challenges are off for this person. */
  readonly scope: AuthorizedGuildScope | null;
  /** Set when Scout could not find out which servers they are in. */
  readonly outage: TRPCError | null;
};

/**
 * The guild rule first, exactly as for everyone before solo access, so someone
 * who shares a server never reaches the personal one. When Scout cannot find
 * out whether they do, the personal scope comes back with the outage, for the
 * caller to decide: enough to show someone their own runs, never to start one.
 */
async function resolveChallengeAccess(
  user: AccountUser,
): Promise<ChallengeAccess> {
  if (!(await soloAccessEnabled(user))) {
    return {
      scope: await resolveAuthorizedChallengeGuildScope(
        requireDiscordUser(user),
      ),
      outage: null,
    };
  }
  const linked = asDiscordLinked(user);
  let outage: TRPCError | null = null;
  if (linked !== null) {
    try {
      const scope = await resolveAuthorizedChallengeGuildScope(linked);
      if (scope !== null) return { scope, outage: null };
    } catch (error) {
      if (!(error instanceof TRPCError) || error.code !== "SERVICE_UNAVAILABLE")
        throw error;
      outage = accessRefused("servers_unavailable", error.message);
    }
  }
  const resolution = await resolveViewerScope(user, exploreAllowlist());
  if (resolution.kind !== "allowed") return { scope: null, outage };
  const { viewer } = resolution;
  if (viewer.servers.state === "unavailable") outage ??= viewer.servers.error;
  // Someone who shares a server has had their answer from their servers.
  return {
    scope:
      viewer.audience === "server"
        ? null
        : await resolvePersonalChallengeScope(user, viewer.ownAccounts),
    outage,
  };
}

function challengesOff(): TRPCError {
  return new TRPCError({
    code: "NOT_FOUND",
    message: "Challenge runs are unavailable",
  });
}

/**
 * Challenge templates are global, but rollout is per server. A signed-in user
 * may use the global surface when at least one of their current Discord guilds
 * has challenge runs enabled, or, sharing none, when it is enabled for them.
 *
 * Returns a branded {@link AuthorizedGuildScope} containing the user's current
 * Discord guilds so downstream Challenge queries cannot silently widen across
 * every server in the database. For anything that changes something: an
 * outage is refused as one.
 */
export async function assertChallengeRunsEnabled(
  user: AccountUser,
): Promise<AuthorizedGuildScope> {
  const { scope, outage } = await resolveChallengeAccess(user);
  if (outage !== null) throw outage;
  if (scope === null) throw challengesOff();
  return scope;
}

/** The same for a read: during an outage someone still sees their own runs. */
export async function assertChallengeRunsReadable(
  user: AccountUser,
): Promise<AuthorizedGuildScope> {
  const { scope, outage } = await resolveChallengeAccess(user);
  if (scope === null) throw outage ?? challengesOff();
  return scope;
}

/** Whether to offer challenges, and whether that answer lacks their servers. */
export async function challengeRunsStatus(user: AccountUser): Promise<{
  enabled: boolean;
  servers: "available" | "unavailable";
}> {
  const { scope, outage } = await resolveChallengeAccess(user);
  if (scope === null && outage !== null) throw outage;
  return {
    enabled: scope !== null,
    servers: outage === null ? "available" : "unavailable",
  };
}
