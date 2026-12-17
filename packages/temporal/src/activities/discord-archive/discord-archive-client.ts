import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import {
  DiscordRestClient,
  type DiscordRestClientHooks,
  type DiscordRestProgress,
} from "#shared/discord-archive/discord-rest-client.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import { discordArchiveDiscordRequestsTotal } from "#observability/metrics-discord-archive.ts";
import { assertApplicationMatchesProfile } from "./discord-archive-discord.ts";
import { createDiscordRateLimitCoordinator } from "./discord-archive-rate-limit.ts";
import { discordArchiveToken } from "./discord-archive-io.ts";

const DISCORD_WAIT_HEARTBEAT_INTERVAL_MS = 15_000;

const CurrentApplicationSchema = z.looseObject({
  id: z.string().regex(/^\d+$/),
});

function temporalDiscordRestHooks(activity: string): DiscordRestClientHooks {
  const context = Context.current();
  const heartbeat = (progress: DiscordRestProgress): void => {
    context.heartbeat({ activity, ...progress });
  };
  return {
    cancellationSignal: context.cancellationSignal,
    onProgress: heartbeat,
    wait: async (delayMs, progress) => {
      let remainingMs = delayMs;
      while (remainingMs > 0) {
        heartbeat({ ...progress, delayMs: remainingMs });
        const chunkMs = Math.min(
          remainingMs,
          DISCORD_WAIT_HEARTBEAT_INTERVAL_MS,
        );
        await context.sleep(chunkMs);
        remainingMs -= chunkMs;
      }
    },
  };
}

/**
 * A Discord REST client for one guild profile, running inside a Temporal
 * activity: heartbeats during waits, cancellation-aware, metrics labelled by
 * guild, and rate-limited through the profile application's shared lease.
 */
export function createArchiveDiscordClient(
  profile: GuildProfile,
  activity: string,
): DiscordRestClient {
  return new DiscordRestClient({
    token: discordArchiveToken(profile),
    rateLimitCoordinator: createDiscordRateLimitCoordinator(
      profile.applicationId,
    ),
    metrics: {
      recordRequest: (outcome) => {
        discordArchiveDiscordRequestsTotal.inc({
          guild: profile.key,
          outcome,
        });
      },
    },
    hooks: temporalDiscordRestHooks(activity),
  });
}

const verifiedProfileKeys = new Set<string>();

/**
 * Proves once per worker process that the mounted token belongs to the
 * profile's declared application. The credential and profile are static for
 * the process lifetime, so one verified request covers every later activity.
 */
export async function verifyProfileApplication(
  client: DiscordRestClient,
  profile: GuildProfile,
): Promise<void> {
  if (verifiedProfileKeys.has(profile.key)) {
    return;
  }
  const response = await client.get(
    "/oauth2/applications/@me",
    CurrentApplicationSchema,
  );
  assertApplicationMatchesProfile({
    profile,
    applicationId: response.data.id,
  });
  verifiedProfileKeys.add(profile.key);
}

/** Test seam: forget verified profiles so each test starts from a clean process. */
export function resetVerifiedProfilesForTest(): void {
  verifiedProfileKeys.clear();
}
