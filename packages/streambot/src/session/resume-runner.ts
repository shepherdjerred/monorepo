import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import type { MediaFeatureGate } from "@shepherdjerred/streambot/config/media-features.ts";
import type { QueuedSource } from "@shepherdjerred/streambot/machine/types.ts";
import { withMode } from "@shepherdjerred/streambot/sources/source.ts";
import type { PlaybackInput } from "@shepherdjerred/streambot/machine/types.ts";
import type { UserbotProvider } from "@shepherdjerred/streambot/pool/userbot-pool.ts";
import {
  MAX_RESUME_ATTEMPTS,
  type Session,
  type SpawnParams,
} from "@shepherdjerred/streambot/session/session-types.ts";
import type { ResumeOutcome } from "@shepherdjerred/streambot/session/voice-recovery.ts";
import {
  deleteState,
  loadState,
  stateFilePath,
} from "@shepherdjerred/streambot/state/persistence.ts";
import {
  buildResumeAnnouncement,
  buildResumeInput,
  type ResumeDecision,
} from "@shepherdjerred/streambot/state/resume.ts";
import type { PersistedStation } from "@shepherdjerred/streambot/state/station-schema.ts";
import { gateRestoredStation } from "@shepherdjerred/streambot/station/station-session-ops.ts";
import type {
  ChannelId,
  GuildId,
} from "@shepherdjerred/streambot/types/ids.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

const log = logger.child("session-manager");

export type ResumeRunnerDeps = {
  readonly config: Config;
  readonly pool: UserbotProvider;
  readonly announce: (
    channelId: ChannelId | null,
    message: string,
  ) => Promise<void>;
  readonly spawn: (params: SpawnParams) => Session;
  /**
   * Rollout gate, when the process has one. Restored items were queued by a previous binary, so
   * their sources carry no `mode` — without re-applying the gate here they would be classified
   * fresh on resume and could pick the voice transport in a guild the feature is off for. The flag
   * is the rollback mechanism; a path that ignores it is a rollback that does not roll back.
   */
  readonly featureGate?: MediaFeatureGate;
};

/**
 * Force restored sources to the pre-split transport when the rollout flag is off for the requester
 * who queued them. Evaluated per item because the flag targets users, and a queue can hold items
 * from several. Leaves the source untouched when the gate is on, so a restored song still gets
 * classified on its merits.
 */
async function applyRolloutGate(
  gate: MediaFeatureGate | undefined,
  guildId: GuildId,
  channelId: ChannelId,
  queue: readonly QueuedSource[] | undefined,
): Promise<QueuedSource[] | undefined> {
  if (gate === undefined || queue === undefined)
    return queue === undefined ? undefined : [...queue];
  const gated: QueuedSource[] = [];
  for (const entry of queue) {
    const enabled = await gate.musicOverVoice({
      guildId,
      channelId,
      userId: entry.requesterId,
    });
    gated.push(
      enabled ? entry : { ...entry, source: withMode(entry.source, "video") },
    );
  }
  return gated;
}

/**
 * Load, decide, and respawn one persisted `(guild, channel)` session. Shared between boot
 * (`SessionManager.resumeAll`) and the voice-loss reconnect path
 * (`VoiceRecoveryCoordinator.attempt`).
 */
export function resumedSpawnFields(
  decision: ResumeDecision,
  station: PersistedStation | undefined,
  opts: {
    origin: "boot" | "reconnect";
    reconnectAttempts?: number | undefined;
  },
): Pick<
  SpawnParams,
  | "resumeKey"
  | "resumeAttempts"
  | "seekSeconds"
  | "station"
  | "recoveredFromVoiceLoss"
  | "reconnectAttempts"
  | "preserveStateOnTeardown"
> {
  return {
    resumeKey: decision.resumeKey,
    resumeAttempts: decision.resumeAttempts,
    seekSeconds: decision.input.initialSeekSeconds ?? 0,
    ...(station === undefined ? {} : { station }),
    ...(opts.origin === "reconnect"
      ? {
          recoveredFromVoiceLoss: true,
          reconnectAttempts: opts.reconnectAttempts ?? 1,
          // Keep the state file until this recovery proves healthy (resumeConfirmed), so a
          // failed rejoin can retry instead of losing the movie.
          preserveStateOnTeardown: true,
        }
      : {}),
  };
}

export async function resumeSession(
  deps: ResumeRunnerDeps,
  guildId: GuildId,
  channelId: ChannelId,
  opts: { origin: "boot" | "reconnect"; reconnectAttempts?: number },
): Promise<ResumeOutcome> {
  const stateDir = deps.config.state.dir;
  const filePath = stateFilePath(stateDir, guildId, channelId);
  const restored = await loadState(
    filePath,
    deps.config.state.resumeMaxAgeSeconds,
  );
  if (restored === null) {
    await deleteState(filePath);
    return "nothing";
  }
  const base: PlaybackInput = {
    guildId,
    channelId,
    idleTimeoutMs: deps.config.idleTimeoutSeconds * 1000,
  };
  const decision = buildResumeInput(restored, base, {
    maxResumeAttempts: MAX_RESUME_ATTEMPTS,
  });
  const station = await gateRestoredStation(
    deps.featureGate,
    guildId,
    channelId,
    decision.station,
  );
  const hasSomething =
    (decision.input.initialQueue?.length ?? 0) > 0 || station !== undefined;
  if (!hasSomething) {
    await deleteState(filePath);
    return "nothing";
  }
  // Evaluated BEFORE acquiring: this awaits a Flags lookup that can reject, and between
  // `pool.acquire()` and `spawn()` nothing owns the entry, so a throw there would leave a userbot
  // marked busy with no session to release it — the pool is bounded, so that is permanent
  // exhaustion until the process restarts.
  const gatedQueue = await applyRolloutGate(
    deps.featureGate,
    guildId,
    channelId,
    decision.input.initialQueue,
  );
  const entry = deps.pool.acquire(guildId);
  if (entry === null) {
    if (deps.pool.canServe(guildId)) {
      // A member userbot exists but is busy — keep the file and retry later (next boot, or the
      // next reconnect attempt; loadState enforces resumeMaxAgeSeconds either way).
      log.warn("no userbot free to resume session (will retry)", {
        guildId,
        channelId,
      });
      return "no-userbot";
    }
    // No pooled userbot is a member of this guild, so it can never be resumed — drop the stale
    // file instead of letting it accumulate until expiry.
    log.warn("dropping unresumable session (no member userbot)", {
      guildId,
      channelId,
    });
    await deleteState(filePath);
    return "unresumable";
  }
  const session = deps.spawn({
    guildId,
    voiceChannelId: channelId,
    statusChannelId: restored.statusChannelId,
    entry,
    input:
      gatedQueue === undefined
        ? decision.input
        : { ...decision.input, initialQueue: gatedQueue },
    ...resumedSpawnFields(decision, station, opts),
  });
  log.info("resumed session", {
    guildId,
    channelId,
    origin: opts.origin,
    resumedCurrent: decision.resumedCurrent,
    droppedForCrashLoop: decision.droppedForCrashLoop,
  });
  const announcement = buildResumeAnnouncement(restored, decision);
  if (announcement !== null) {
    await deps.announce(session.statusChannelId, announcement);
  }
  return "resumed";
}
