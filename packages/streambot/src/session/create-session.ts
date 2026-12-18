import { createActor } from "xstate";
import { webRemoteUrl } from "@shepherdjerred/streambot/discord/web-link.ts";
import { playerCardEnabled } from "@shepherdjerred/streambot/config/dynamic.ts";
import { StatusReporter } from "@shepherdjerred/streambot/discord/status-reporter.ts";
import type { PosterFetcher } from "@shepherdjerred/streambot/metadata/tmdb.ts";
import { createPlaybackMachine } from "@shepherdjerred/streambot/machine/playback-machine.ts";
import { buildPlaybackActors } from "@shepherdjerred/streambot/session/playback-actors.ts";
import { buildPlaybackView } from "@shepherdjerred/streambot/machine/view.ts";
import { PlayerCardManager } from "@shepherdjerred/streambot/discord/player-card/player-card-manager.ts";
import {
  CHECKPOINT_MS,
  keyOf,
  type Session,
  type SpawnParams,
  type SessionManagerDeps,
} from "@shepherdjerred/streambot/session/session-types.ts";
import { createPlaybackInspector } from "@shepherdjerred/streambot/session/playback-log.ts";
import { createSessionVoiceAssistant } from "@shepherdjerred/streambot/session/voice-session-factory.ts";
import { SessionObserver } from "@shepherdjerred/streambot/session/session-observer.ts";
import type { RoomChangeHub } from "@shepherdjerred/streambot/session/room-change-hub.ts";
import type { RoomOccupancy } from "@shepherdjerred/streambot/streamer/room-occupancy.ts";
import {
  logSendStall,
  stallDisposition,
} from "@shepherdjerred/streambot/streamer/stall-report.ts";
import { TeardownHold } from "@shepherdjerred/streambot/session/teardown-hold.ts";
import type { StationFeeder } from "@shepherdjerred/streambot/station/station-feeder.ts";
import type {
  GuildId,
  ChannelId,
  UserId,
} from "@shepherdjerred/streambot/types/ids.ts";
import type {
  StationKind,
  StationScope,
  TvPreset,
} from "@shepherdjerred/streambot/state/station-schema.ts";
type CreateSessionOptions = {
  deps: SessionManagerDeps;
  /** Told about every change a viewer of this room could see; see `room-change-hub.ts`. */
  changes: RoomChangeHub;
  /** Whether the room has a human listener; decides whether a send stall holds or recovers. */
  occupancy: RoomOccupancy;
  stationFeeder: StationFeeder;
  controlVoiceStation?: (input: {
    session: Session;
    kind?: StationKind | undefined;
    userId: UserId;
    action: "start" | "stop";
    tvPreset?: TvPreset | undefined;
    seed?: string | undefined;
    scope?: StationScope | undefined;
    signal: AbortSignal;
  }) => Promise<string>;
  fetchPoster: PosterFetcher | undefined;
  sessions: Map<string, Session>;
  teardown: (session: Session) => void;
  beginVoiceRecovery: (session: Session) => void;
  totalQueueLength: () => number;
  updateStates: () => void;
  saveSnapshot: (
    session: Session,
    positionOverrideSeconds?: number,
  ) => Promise<void>;
  refreshAssistant: (guildId: GuildId, channelId: ChannelId) => Promise<void>;
};
export function createSession(
  params: SpawnParams,
  options: CreateSessionOptions,
): Session {
  const identity =
    params.playbackChannel === undefined
      ? {}
      : {
          playbackChannel: params.playbackChannel,
          instanceId: params.instanceId ?? crypto.randomUUID(),
        };
  const { entry } = params;
  const actors = buildPlaybackActors({
    entry,
    resolveSource: options.deps.resolveSource,
    ...(options.deps.prepareSportsInput === undefined
      ? {}
      : { prepareSportsInput: options.deps.prepareSportsInput }),
    teardownHold: () => session.teardownHold,
    beforeStream: (input) => options.saveSnapshot(session, input.seekSeconds),
  });
  const actor = createActor(createPlaybackMachine(actors), {
    input: params.input,
    inspect: createPlaybackInspector(
      keyOf(params.guildId, params.voiceChannelId),
    ),
  });
  const reporter = new StatusReporter((message) =>
    options.deps.announce(params.statusChannelId, message),
  );
  // Build before the session record so `view()` can close over actor and userbot directly.
  const card = new PlayerCardManager({
    webUrl: (requester) =>
      webRemoteUrl(
        options.deps.config,
        params.guildId,
        requester,
        params.playbackChannel,
      ),
    owner: {
      ...identity,
      guildId: params.guildId,
      voiceChannelId: params.voiceChannelId,
    },
    statusChannelId: params.statusChannelId,
    port: options.deps.cards,
    view: () =>
      buildPlaybackView(actor.getSnapshot(), entry.userbot.getPosition()),
    enabled: playerCardEnabled(options.deps.config.playerCard.enabled),
    tickMs: options.deps.config.playerCard.tickMs,
    repostAfterMessages: options.deps.config.playerCard.repostAfterMessages,
    ...(options.fetchPoster === undefined
      ? {}
      : { fetchPoster: options.fetchPoster }),
    ...(options.deps.songArtwork === undefined
      ? {}
      : { songArtwork: options.deps.songArtwork }),
    ...(options.deps.library === undefined
      ? {}
      : { library: options.deps.library }),
  });

  // A station starts, stops and records its recent items by reassigning `session.station`, which
  // no actor event reports, so the setter is where web viewers of the room learn about it.
  let station = params.station;
  let voiceChannelId = params.voiceChannelId;
  const notifyRoom = () => {
    options.changes.notify({
      guildId: params.guildId,
      channelId: voiceChannelId,
      userId: null,
    });
  };
  const session: Session = {
    ...identity,
    key: keyOf(params.guildId, params.voiceChannelId, params.playbackChannel),
    guildId: params.guildId,
    // A moved session leaves its old room as well as entering the new one; viewers of the old
    // room never see a notification that names the new channel.
    get voiceChannelId() {
      return voiceChannelId;
    },
    set voiceChannelId(value) {
      notifyRoom();
      voiceChannelId = value;
      notifyRoom();
    },
    statusChannelId: params.statusChannelId,
    entry,
    actor,
    reporter,
    card,
    unsubscribe: () => {
      /* replaced once the actor subscription is created below */
    },
    hasStarted: false,
    persistResumeKey: params.resumeKey,
    persistResumeAttempts: params.resumeAttempts,
    resumeConfirmed: false,
    bootAtMs: Date.now(),
    lastKnownPositionSeconds: params.seekSeconds ?? 0,
    checkpointTimer: null,
    snapshotTail: Promise.resolve(),
    torndown: false,
    preserveStateOnTeardown: params.preserveStateOnTeardown ?? false,
    reconnectAttempts: params.reconnectAttempts ?? 0,
    recoveredFromVoiceLoss: params.recoveredFromVoiceLoss ?? false,
    voiceRecoveryStarted: false,
    pendingSubtitleMenu: false,
    historyRunRecorded: false,
    get station() {
      return station;
    },
    set station(value) {
      station = value;
      notifyRoom();
    },
    seek: async (seconds) => {
      const applied = await session.entry.userbot.seek(seconds);
      if (applied) notifyRoom();
      return applied;
    },
    voiceAssistant: null,
    teardownHold: new TeardownHold(() => {
      options.teardown(session);
    }),
  };
  const controlVoiceStation = options.controlVoiceStation;
  if (params.playbackChannel === undefined)
    session.voiceAssistant = createSessionVoiceAssistant(
      options.deps,
      session,
      {
        stationFeeder: options.stationFeeder,
        ...(controlVoiceStation === undefined
          ? {}
          : {
              controlStation: (input) =>
                controlVoiceStation({ session, ...input }),
            }),
      },
    );
  // Trigger 1: the fork's voice ws `close` event, including silent-to-EOF cases.
  entry.userbot.setVoiceCloseListener((info) => {
    if (session.playbackChannel !== undefined && info.source === "go-live") {
      if (info.deliberate) {
        session.actor.send({
          type: "STREAMER_VOICE_DETACHED",
          reason: "Go Live was disconnected",
        });
        return;
      }
      session.actor.send({
        type: "PRODUCER_STALLED",
        reason: "Go Live connection lost",
        positionSeconds: entry.userbot.getPosition() ?? 0,
      });
      return;
    }
    options.beginVoiceRecovery(session);
  });
  // Stall watchdog: ffmpeg alive but producing nothing, or frames not reaching the voice
  // connection → the machine's bounded stall recovery (retry at position, pipeline ladder). Without
  // this the machine would sit in `streaming` forever on a wedged pipeline. A send stall in a room
  // with nobody listening is held instead: retrying cannot help, and each failed retry would burn
  // a queued item before the alone timer ends the room.
  entry.userbot.setStallListener((info) => {
    const disposition = stallDisposition(info, {
      alone: options.occupancy.isAlone(session.guildId, session.voiceChannelId),
    });
    logSendStall(info, disposition);
    if (disposition === "hold") return "hold";
    session.actor.send({
      type: "PRODUCER_STALLED",
      reason: info.reason,
      positionSeconds: info.positionSeconds,
    });
    return "recover";
  });

  const observer = new SessionObserver({
    session,
    history: options.deps.history,
    totalQueueLength: () => options.totalQueueLength(),
    updateStates: options.updateStates,
  });
  const subscription = actor.subscribe((snapshot) => {
    observer.handle(snapshot);
    options.stationFeeder.poke(session);
    notifyRoom();
  });
  session.unsubscribe = () => {
    subscription.unsubscribe();
    notifyRoom();
  };

  options.sessions.set(session.key, session);
  actor.start();
  if (session.station !== undefined) {
    options.stationFeeder.poke(session);
  }
  session.checkpointTimer = setInterval(() => {
    void options.saveSnapshot(session);
  }, CHECKPOINT_MS);
  if (session.playbackChannel !== undefined)
    void options.refreshAssistant(session.guildId, session.voiceChannelId);
  return session;
}
