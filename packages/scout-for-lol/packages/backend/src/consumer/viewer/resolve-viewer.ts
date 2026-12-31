import { TRPCError } from "@trpc/server";
import { resolveConsumerGuildAccess } from "#src/consumer/access.ts";
import { soloAccessEnabled } from "#src/consumer/viewer/solo-access.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import {
  readOwnedRiotAccounts,
  type ViewerScope,
  type ViewerServers,
} from "#src/lib/viewer/scope.ts";
import { accessRefused } from "#src/trpc/access-refusal.ts";
import { requireDiscordUser } from "#src/trpc/discord-link.ts";

export type ViewerResolution =
  | { readonly kind: "allowed"; readonly viewer: ViewerScope }
  | { readonly kind: "forbidden" }
  | { readonly kind: "unavailable" };

/** Typed however Scout failed to find out, so every page says the same. */
function serversUnavailable(message: string): TRPCError {
  return accessRefused("servers_unavailable", message);
}

async function viewerWith(
  user: AccountUser,
  servers: ViewerServers,
  audience: ViewerScope["audience"],
): Promise<ViewerScope> {
  return {
    accountId: user.id,
    discordId: user.discordId,
    discordUsername: user.discordUsername,
    ownAccounts: await readOwnedRiotAccounts(user.id),
    friends: [],
    servers,
    audience,
  };
}

/**
 * The one answer to "what may this person see", for every consumer surface.
 *
 * Someone with no Discord is never looked up there. Someone with Discord is,
 * and what follows depends on the answer: servers in common give today's
 * access whatever the solo flag says; none in common, or no answer, give their
 * own things when the flag is on for them and today's refusal when it is not.
 * An expired Discord sign-in is always reported, because signing in fixes it.
 *
 * `eligibleGuildIds` is the stage's allowlist; production ignores it and asks
 * where Scout is installed.
 */
export async function resolveViewerScope(
  user: AccountUser,
  eligibleGuildIds: string[],
): Promise<ViewerResolution> {
  const { discordId } = user;
  if (discordId === null) {
    if (!(await soloAccessEnabled(user))) requireDiscordUser(user);
    return {
      kind: "allowed",
      viewer: await viewerWith(user, { state: "known", guilds: [] }, "solo"),
    };
  }

  let access: Awaited<ReturnType<typeof resolveConsumerGuildAccess>>;
  try {
    access = await resolveConsumerGuildAccess(
      { ...user, discordId },
      eligibleGuildIds,
    );
  } catch (error) {
    if (
      !(error instanceof TRPCError) ||
      error.code !== "SERVICE_UNAVAILABLE" ||
      !(await soloAccessEnabled(user))
    ) {
      throw error;
    }
    return {
      kind: "allowed",
      viewer: await viewerWith(
        user,
        { state: "unavailable", error: serversUnavailable(error.message) },
        "unverified",
      ),
    };
  }

  if (access.kind === "allowed") {
    return {
      kind: "allowed",
      viewer: await viewerWith(
        user,
        { state: "known", guilds: access.guilds },
        "server",
      ),
    };
  }
  if (!(await soloAccessEnabled(user))) return { kind: access.kind };
  return {
    kind: "allowed",
    viewer:
      access.kind === "forbidden"
        ? await viewerWith(user, { state: "known", guilds: [] }, "solo")
        : await viewerWith(
            user,
            {
              state: "unavailable",
              error: serversUnavailable(
                "Scout could not verify its connected servers. Try again soon.",
              ),
            },
            "unverified",
          ),
  };
}
