import configuration from "#src/configuration.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { resolveViewerScope } from "#src/consumer/viewer/resolve-viewer.ts";
import { withServers, type ViewerScope } from "#src/lib/viewer/scope.ts";
import { exploreAllowlist } from "#src/explore/access.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import { accessRefused } from "#src/trpc/access-refusal.ts";

const PLAYER_PROFILES_FLAG = "scout-consumer-player-profiles-enabled";

export type PlayerViewerResult =
  | { kind: "allowed"; viewer: ViewerScope }
  | { kind: "forbidden"; reason: "no_shared_guild" | "feature_disabled" }
  | { kind: "unavailable" };

/**
 * The viewer for player pages, champion pages, Home and live games.
 *
 * Player pages are switched on per server, so someone who shares servers sees
 * the ones with it on, and is refused when it is off in all of them; they do
 * not fall back to being someone with no server. Someone who shares none has
 * no server to ask, so solo access is itself the switch. Re-evaluated on every
 * request; no caller may keep it.
 */
export async function resolvePlayerViewer(
  user: AccountUser,
): Promise<PlayerViewerResult> {
  const resolution = await resolveViewerScope(user, exploreAllowlist());
  if (resolution.kind !== "allowed") {
    return resolution.kind === "unavailable"
      ? { kind: "unavailable" }
      : { kind: "forbidden", reason: "no_shared_guild" };
  }
  const { viewer } = resolution;
  if (viewer.servers.state === "unavailable") {
    // With nothing of their own to show, "try again" is the whole answer.
    if (viewer.ownAccounts.length === 0) throw viewer.servers.error;
    return { kind: "allowed", viewer };
  }
  if (viewer.audience === "solo") return { kind: "allowed", viewer };

  const evaluations = await Promise.all(
    viewer.servers.guilds.map(async (guild) => ({
      guild,
      enabled: await isPolicyEnabled(PLAYER_PROFILES_FLAG, {
        server: guild.id,
        environment: configuration.environment,
      }),
    })),
  );
  const guilds = evaluations
    .filter((evaluation) => evaluation.enabled)
    .map((evaluation) => evaluation.guild);
  return guilds.length === 0
    ? { kind: "forbidden", reason: "feature_disabled" }
    : { kind: "allowed", viewer: withServers(viewer, guilds) };
}

export async function assertPlayerViewer(
  user: AccountUser,
): Promise<ViewerScope> {
  const result = await resolvePlayerViewer(user);
  if (result.kind === "allowed") return result.viewer;
  if (result.kind === "unavailable") {
    throw accessRefused(
      "servers_unavailable",
      "Scout could not verify its connected servers. Try again soon.",
    );
  }
  throw accessRefused(
    result.reason === "no_shared_guild"
      ? "no_shared_server"
      : "feature_disabled",
    "Player profiles are not available for your shared servers.",
  );
}
