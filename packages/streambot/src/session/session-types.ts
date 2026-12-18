import type { Actor } from "xstate";
import type { PrepareSportsInput } from "@shepherdjerred/streambot/sports/prepared-input.ts";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import type {
  UserbotProvider,
  UserbotEntry,
} from "@shepherdjerred/streambot/pool/userbot-pool.ts";
import type {
  PlaybackEvent,
  PlaybackInput,
  ResolveSourceInput,
  ResolvedSource,
} from "@shepherdjerred/streambot/machine/types.ts";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";
import type { SongArtwork } from "@shepherdjerred/streambot/music/song-artwork.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import type {
  LocalVoiceModels,
  SpokenFeedbackClips,
} from "@shepherdjerred/voice-assistant";
import type {
  VoiceCaptureManager,
  VoiceDebugCaptureStatus,
  VoiceDebugStartResult,
  VoiceDebugStopResult,
} from "@shepherdjerred/streambot/voice/capture-manager.ts";
import type { createPlaybackMachine } from "@shepherdjerred/streambot/machine/playback-machine.ts";
import type { PlaybackView } from "@shepherdjerred/streambot/machine/view.ts";
import type {
  DispatchedItem,
  ItemTokens,
} from "@shepherdjerred/streambot/session/item-tokens.ts";
import type {
  PlayerCardManager,
  PlayerCardPort,
} from "@shepherdjerred/streambot/discord/player-card/player-card-manager.ts";
import type { StatusReporter } from "@shepherdjerred/streambot/discord/status-reporter.ts";
import type { SubtitleCandidate } from "@shepherdjerred/streambot/sources/subtitles.ts";
import type { PersistedStation } from "@shepherdjerred/streambot/state/station-schema.ts";
import type { StationCuratorRegistry } from "@shepherdjerred/streambot/station/station-types.ts";
import type {
  ChannelId,
  GuildId,
  UserId,
} from "@shepherdjerred/streambot/types/ids.ts";
import type { VoiceAssistantSession } from "@shepherdjerred/streambot/voice/voice-assistant-session.ts";
import type { DiscoveryService } from "@shepherdjerred/streambot/discovery/discovery-service.ts";
import type { MediaHistoryStore } from "@shepherdjerred/streambot/history/media-history.ts";
import type { MediaFeatureGate } from "@shepherdjerred/streambot/config/media-features.ts";
import type { SportsCatalog } from "@shepherdjerred/streambot/sports/types.ts";
import type { TeardownHold } from "@shepherdjerred/streambot/session/teardown-hold.ts";
import type { PlaybackChannelNumber } from "@shepherdjerred/streambot/types/playback-channel.ts";

/** How often to checkpoint a session's playback state to disk for resume. */
export const CHECKPOINT_MS = 10 * 1000;
/** Once a resume has streamed healthily this long, mark it confirmed (reset the crash-loop counter). */
export const RESUME_CONFIRM_MS = 30 * 1000;
/** Skip resuming an item that has crashed the bot this many consecutive boots (crash-loop guard). */
export const MAX_RESUME_ATTEMPTS = 3;

type PlaybackActor = Actor<ReturnType<typeof createPlaybackMachine>>;

/** The slice of a session the command handler drives — bound to one guild + voice channel. */
export type SessionHandle = {
  readonly playbackChannel?: PlaybackChannelNumber;
  readonly instanceId?: string;
  dispatch: (event: PlaybackEvent) => void;
  view: () => PlaybackView;
  station?: () => PersistedStation | null;
  setVolume: (percent: number) => Promise<boolean>;
  seek: (seconds: number) => Promise<boolean>;
  /** Discord userbot identity that owns assistant replies for this session. */
  assistantUserId: () => string | null;
  /** Current DAVE readiness of the normal assistant voice transport. */
  assistantDaveReady: () => boolean;
  startVoiceDebugCapture: (durationSeconds: number) => VoiceDebugStartResult;
  stopVoiceDebugCapture: () => VoiceDebugStopResult;
  voiceDebugCaptureStatus: () => VoiceDebugCaptureStatus | null;
  /** Enumerate burnable subtitle candidates for the currently-playing item (`/stream subtitles`'s picker). Empty when nothing is playing. */
  listSubtitleCandidates: (signal: AbortSignal) => Promise<SubtitleCandidate[]>;
  /**
   * A stable identity of the currently-playing source (`file:<path>` / `url:<url>` /
   * `search:<query>`), or `null` if nothing is playing. Captured when the subtitle picker opens and
   * read again right before dispatching `CHANGE_SUBTITLES`, to detect playback having advanced to a
   * *different* item during the picker's (up to 2-minute) wait — including a same-title swap that a
   * title comparison would miss. A trackRef built for the old item applied to a different item would
   * either burn the wrong track or throw in the exact subtitle resolver. The `kind:` prefix also
   * subsumes the source-kind check (a `file:` id can never equal a `url:`/`search:` id).
   */
  currentSourceId: () => string | null;
  /** Opaque per-entry tokens (see `item-tokens.ts`); safe to show to a remote client. */
  itemTokens: () => ItemTokens;
  /** Dispatch an event and report where the first entry it added landed, if any. */
  dispatchTracked: (event: PlaybackEvent) => DispatchedItem | null;
  /** True while a subtitle picker is already open for this session (single-flight guard). */
  hasPendingSubtitleMenu: () => boolean;
  /** Claim the single-flight slot; returns false if one was already claimed. */
  claimSubtitleMenu: () => boolean;
  /** Release the single-flight slot (call on pick, timeout, or error). */
  releaseSubtitleMenu: () => void;
};

export type Session = {
  readonly playbackChannel?: PlaybackChannelNumber;
  readonly instanceId?: string;
  key: string;
  readonly guildId: GuildId;
  voiceChannelId: ChannelId;
  readonly statusChannelId: ChannelId | null;
  readonly entry: UserbotEntry;
  readonly actor: PlaybackActor;
  readonly reporter: StatusReporter;
  /** The live now-playing card with playback controls, posted to `statusChannelId`. */
  readonly card: PlayerCardManager;
  unsubscribe: () => void;
  /** True once the machine has left `idle` at least once, so we don't tear down on the boot snapshot. */
  hasStarted: boolean;
  // Per-session resume bookkeeping (mirrors the former single-instance loop in index.ts).
  persistResumeKey: string | null;
  persistResumeAttempts: number;
  resumeConfirmed: boolean;
  readonly bootAtMs: number;
  lastKnownPositionSeconds: number;
  checkpointTimer: ReturnType<typeof setInterval> | null;
  snapshotTail: Promise<void>;
  /** Set at teardown so a queued checkpoint can't re-write the file after we delete it. */
  torndown: boolean;
  // Voice-loss recovery bookkeeping.
  /** Keep the resume state file at teardown (transient voice loss / unconfirmed recovery). */
  preserveStateOnTeardown: boolean;
  /** Reconnect attempts already consumed for the current voice-loss incident (0 = fresh session). */
  reconnectAttempts: number;
  /** True when this session was spawned by the voice-loss reconnect path (not boot / manual play). */
  readonly recoveredFromVoiceLoss: boolean;
  /** Sync re-entrancy latch: set when a voice-loss recovery has begun for this session. */
  voiceRecoveryStarted: boolean;
  /** Single-flight guard: true while a `/stream subtitles` picker is open for this session. */
  pendingSubtitleMenu: boolean;
  /** Prevent duplicate playback-run rows during repeated snapshots of one streaming state. */
  historyRunRecorded: boolean;
  /**
   * Seek the userbot. A seek dispatches no actor event, so this is also where web viewers of the
   * room learn the new position; every seek path (commands, chapters, voice) goes through it.
   */
  readonly seek: (seconds: number) => Promise<boolean>;
  /** Active continuous Radio / TV station state when enabled for this session. */
  station: PersistedStation | undefined;
  /** Per-session wake/VAD/Realtime lifecycle, absent when the feature is disabled. */
  voiceAssistant: VoiceAssistantSession | null;
  readonly teardownHold: TeardownHold;
};

/** Everything needed to spin up a session actor (manual play, boot resume, or reconnect). */
export type SpawnParams = {
  playbackChannel?: PlaybackChannelNumber;
  instanceId?: string;
  guildId: GuildId;
  voiceChannelId: ChannelId;
  statusChannelId: ChannelId | null;
  entry: UserbotEntry;
  input: PlaybackInput;
  resumeKey: string | null;
  resumeAttempts: number;
  seekSeconds?: number;
  station?: PersistedStation | undefined;
  recoveredFromVoiceLoss?: boolean;
  reconnectAttempts?: number;
  preserveStateOnTeardown?: boolean;
};

export const IDLE_VIEW: PlaybackView = {
  state: "idle",
  current: null,
  queue: [],
  loop: "off",
  volume: 100,
  positionSeconds: null,
  paused: false,
  listening: false,
};

/** A no-op handle for commands that target a guild/channel with no active session. */
export const EMPTY_HANDLE: SessionHandle = {
  dispatch: () => {
    /* no active session: ignore control events */
  },
  view: () => IDLE_VIEW,
  station: () => null,
  setVolume: () => Promise.resolve(false),
  seek: () => Promise.resolve(false),
  assistantUserId: () => null,
  assistantDaveReady: () => false,
  startVoiceDebugCapture: () => ({ outcome: "disabled" }),
  stopVoiceDebugCapture: () => ({ outcome: "none" }),
  voiceDebugCaptureStatus: () => null,
  listSubtitleCandidates: () => Promise.resolve([]),
  currentSourceId: () => null,
  itemTokens: () => ({ current: null, queue: [] }),
  dispatchTracked: () => null,
  hasPendingSubtitleMenu: () => false,
  claimSubtitleMenu: () => true,
  releaseSubtitleMenu: () => {
    /* no active session: nothing to release */
  },
};

export function keyOf(
  guildId: GuildId,
  channelId: ChannelId,
  playbackChannel?: PlaybackChannelNumber,
): string {
  return `${guildId}:${channelId}${playbackChannel === undefined ? "" : `:${String(playbackChannel)}`}`;
}

/**
 * What a session manager needs to run one playback session.
 *
 * The voice-session factory takes this as its parameter and the manager
 * imports the factory back, so the contract lives here rather than beside
 * either of them.
 */
export type SessionManagerDeps = {
  readonly prepareSportsInput?: PrepareSportsInput;
  readonly config: Config;
  readonly pool: UserbotProvider;
  /** Resolve a queued source to an ffmpeg input (injected so the machine stays pure + testable). */
  readonly resolveSource: (
    input: ResolveSourceInput,
    signal: AbortSignal,
  ) => Promise<ResolvedSource>;
  /** Post a world-readable notice to a channel (no-op when the channel is null/unknown). */
  readonly announce: (
    channelId: ChannelId | null,
    message: string,
  ) => Promise<void>;
  /** Discord effects for the player card, plus its message → session routing table. */
  readonly cards: PlayerCardPort;
  readonly library?: () => readonly LibraryEntry[];
  /** The web remote's album-art lookup, bound once the web server starts; see `PlayerCardManager`. */
  readonly songArtwork?: () => SongArtwork | undefined;
  readonly resolvePlaySource?: (
    source: Source,
    signal: AbortSignal,
  ) => Promise<ResolvedSource>;
  readonly voiceModels?: LocalVoiceModels | null;
  /** Loaded at boot alongside the models; fatal when missing while voice is enabled. */
  readonly voiceFeedbackClips?: SpokenFeedbackClips | null;
  /** Process-wide diagnostic capture and attempt-correlation owner. */
  readonly voiceCaptureManager?: VoiceCaptureManager;
  readonly discovery?: DiscoveryService;
  readonly history?: MediaHistoryStore;
  readonly featureGate?: MediaFeatureGate;
  readonly sports?: SportsCatalog;
  readonly stationCurators?: StationCuratorRegistry;
  readonly voiceRoomHumanIds?: (
    guildId: GuildId,
    channelId: ChannelId,
  ) => readonly UserId[];
};

/** Playback machine states between a play and the end of its queue. */
const PLAYBACK_IN_PROGRESS: ReadonlySet<string> = new Set([
  "joining",
  "advance",
  "skipped",
  "resolving",
  "streaming",
  "failed",
]);

/** Distinct voice rooms in which at least one session's playback is under way. */
export function countPlayingRooms(sessions: Iterable<Session>): number {
  const rooms = new Set<string>();
  for (const session of sessions) {
    const state = session.actor.getSnapshot().value;
    if (typeof state === "string" && PLAYBACK_IN_PROGRESS.has(state))
      rooms.add(keyOf(session.guildId, session.voiceChannelId));
  }
  return rooms.size;
}
