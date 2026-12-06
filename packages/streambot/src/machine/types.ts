import { z } from "zod";
import type {
  DiscordTopologyEvent,
  ProducerHealthEvent,
} from "@shepherdjerred/discord-stream-lifecycle/types";
import type {
  Source,
  SubtitlePref,
} from "@shepherdjerred/streambot/sources/source.ts";
import type { Chapter } from "@shepherdjerred/streambot/sources/chapters.ts";
import type {
  ProbedAudio,
  ProbedVideo,
  RankedTracks,
} from "@shepherdjerred/streambot/sources/probed-media.ts";
import type { SportsPlaybackRecipe } from "@shepherdjerred/streambot/sports/prepared-input.ts";
import type {
  MediaKind,
  MediaKindDecidedBy,
} from "@shepherdjerred/streambot/sources/media-kind.ts";
import type {
  ChannelId,
  GuildId,
  UserId,
} from "@shepherdjerred/streambot/types/ids.ts";

/** Loop mode: off (drop finished), track (replay current), queue (cycle the whole queue). */
export const LoopModeSchema = z.enum(["off", "track", "queue"]);
export type LoopMode = z.infer<typeof LoopModeSchema>;

/** What kind of failure last occurred — used to drive the public "blocked" shaming message. */
export type ErrorKind = "blocked" | "generic" | "crash" | "stall" | "timeout";

/**
 * Which ffmpeg pipeline a stream segment runs on. The recovery ladder walks these in order of
 * quality: `hw` (full-GPU: decode/scale/tonemap/encode on device surfaces, ~6x realtime headroom
 * on 4K HDR) → `hw-upload` (GPU decode to system memory + `hwupload` back for GPU filters/encode
 * — immune to ffmpeg's mid-stream hwaccel-flip renegotiation crash, ~1.3x realtime) → `sw`
 * (software decode/scale/tonemap, GPU encode via outFilters hwupload — the last resort).
 */
export type PipelineMode = "hw" | "hw-upload" | "sw";

/** Why a crash-recovery retry (or give-up) happened — drives the user-facing announcement. */
export type CrashReason =
  | "crash"
  | "ended-short"
  | "stall"
  | "provider-session";

/**
 * One-shot notice that a stream segment died and what the machine did about it. The status
 * reporter announces each distinct `nonce` exactly once (same pattern as `blockedNonce`).
 */
export type CrashNotice = {
  readonly nonce: number;
  readonly kind: "retry" | "gave-up";
  readonly reason: CrashReason;
  readonly title: string;
  /** Position (seconds) playback had reached when the segment died. */
  readonly positionSeconds: number;
  /** Reconnect at the live edge instead of resuming at the failed offset. */
  readonly live?: boolean;
  /** A `gave-up` with no retry: the item stalled at its end, so there was nothing left to replay. */
  readonly atEndOfMedia?: boolean;
  /** 1-based retry attempt this notice announces (for `retry`) or the total attempts spent. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Pipeline the retry will use (for `retry`) or the last one tried (for `gave-up`). */
  readonly pipelineMode: PipelineMode;
};

/**
 * Opaque handle to an active voice connection, produced by the `joinVoice` actor and consumed by
 * `runStream` / `leaveVoice`. The machine only passes it around.
 */
export type VoiceHandle = {
  readonly guildId: GuildId;
  readonly channelId: ChannelId;
};

/** A subtitle track ready to burn into the video: a staged text file or an embedded image stream. */
export type ResolvedSubtitle = ResolvedTextSubtitle | ResolvedImageSubtitle;

/** A text track (SRT/ASS/VTT) staged to a safe file for libass. */
export type ResolvedTextSubtitle = {
  readonly kind: "text";
  /** Safe file the ffmpeg `subtitles` filter reads — a staged temp copy or a persistent cache entry. */
  readonly path: string;
  /**
   * Fonts extracted from the source's attachments (MKV) for an ASS/SSA track, passed to libass as
   * `fontsdir`. Absent when the track is not ASS or the source attaches no fonts.
   */
  readonly fontsDir?: string;
  /**
   * Temp file or per-item temp directory to remove (recursively) once the stream ends — set only for
   * one-shot staged copies (sidecars, yt-dlp downloads, uncached embedded extracts; never a user
   * file). Absent for a persistent subtitle-cache entry, which must survive for the next play.
   */
  readonly cleanupPath?: string;
};

/**
 * An image track (PGS/VobSub/DVB) of the playback input itself. Nothing is staged: ffmpeg overlays
 * the input's own subtitle stream, so there is nothing to clean up.
 */
export type ResolvedImageSubtitle = {
  readonly kind: "image";
  /** Subtitle-relative stream index in the playback input (`0:s:<i>`). */
  readonly subtitleIndex: number;
  readonly codec: string;
};

/** A source resolved to something ffmpeg can read (a local path or a direct stream URL). */
export type ConcreteResolvedSource = {
  readonly title: string;
  readonly ffmpegInput: string;
  /** Stable selected source for checkpoint/replay; never the signed ffmpeg input. */
  readonly playbackSource?: Source;
  /**
   * Which transport carries this item: `music` audio-only over the voice connection, `video` over
   * Go Live. REQUIRED, not optional — an optional field would push a `?? "video"` default into the
   * streamer, the one place where guessing wrong is a user-visible bug (a song opening a Go Live
   * tile, or worse, a video-typed play with no video track hard-throwing inside the fork).
   */
  readonly mediaKind: MediaKind;
  /** Which classifier rule produced {@link mediaKind}. Present for resolve-time diagnostics. */
  readonly decidedBy?: MediaKindDecidedBy;
  /** True when the queued request came from a spoken voice command. */
  readonly spoken?: boolean;
  /**
   * HTTP headers the primary input must be fetched with (yt-dlp's `http_headers` for the format it
   * selected: User-Agent, Referer, Cookie, …). Maps onto `prepareStream`'s `customHeaders`. Absent
   * for local files and for sources whose extractor set no headers.
   */
  readonly ffmpegInputHeaders?: Readonly<Record<string, string>>;
  /** Provider-specific input demuxer options, never inferred from arbitrary user URLs. */
  readonly ffmpegInputOptions?: readonly string[];
  /**
   * A live broadcast rather than seekable media: it arrives at realtime and cannot be read ahead,
   * so the send pacer keeps a rebuffer cushion behind the live edge (`stream.liveBufferMs`).
   */
  readonly live?: true;
  /** Live HLS whose segments may restart timestamps at an ad/content discontinuity. */
  readonly discontinuousLive?: boolean;
  /** Single video rendition to use when an HLS master advertises multiple tracks. */
  readonly ffmpegVideoStreamIndex?: number;
  /** Audio rendition selected by ffprobe for a multi-track live source. */
  readonly ffmpegAudioStreamIndex?: number;
  /**
   * Second ffmpeg input, carrying audio only. Set when yt-dlp satisfied the video selector with a
   * `+` merge — the normal case on YouTube, where muxed formats have all but disappeared — and
   * consumed by `prepareStream`'s second input (`-map 1:a:0`). Absent for music (whose single input
   * is already the audio) and for muxed sources (direct `.mp4`, HLS), where one input carries both.
   */
  readonly audioInput?: string;
  /**
   * Headers for {@link audioInput}, which is a *separately signed* URL with its own header set —
   * a merge result carries no shared top-level `http_headers` to reuse. These belong on the second
   * input specifically, which is what `prepareStream`'s `audioInput.inputOptions` exists for;
   * `httpHeaderInputOptions` in `sources/format-select.ts` renders them.
   */
  readonly audioInputHeaders?: Readonly<Record<string, string>>;
  readonly audioInputOptions?: readonly string[];
  /** Chapter markers (ffprobe for files, yt-dlp for URLs); empty when none are available. */
  readonly chapters: readonly Chapter[];
  /** Burnable subtitle for this source, if one was found and subtitles are enabled. */
  readonly subtitle?: ResolvedSubtitle;
  /**
   * Input is HDR (PQ/HLG transfer, from the resolve-time ffprobe). Drives the HDR→SDR tonemap in
   * the stream pipeline; absent (probe failed or SDR) → no tonemap.
   */
  readonly hdr?: boolean;
  /**
   * How the chosen video stream is meant to be shown (display aspect, rotation, frame rate,
   * interlacing, colour), from the resolve-time ffprobe. Absent when the probe failed, in which
   * case the stream keeps the configured output box.
   */
  readonly probedVideo?: ProbedVideo;
  /** The chosen audio stream's channel layout, from the same probe. */
  readonly probedAudio?: ProbedAudio;
  /**
   * The probe-ranked audio track and video variant. Played instead of the fields above only while
   * `streambot-audio-track-ranking-enabled` is on for the segment; absent when the probe failed.
   */
  readonly rankedTracks?: RankedTracks;
  /**
   * Media duration (seconds, from the resolve-time ffprobe). Lets the streamer distinguish a real
   * end of media from a premature exit-0 truncation (network URL expiry, container short-read).
   * Absent when the probe failed or the source has no known duration (live streams).
   */
  readonly durationSeconds?: number;
  /** Stable display/persistence metadata. Never contains yt-dlp's signed direct media URL. */
  readonly provenance?: {
    readonly provider: "local" | "youtube" | "url";
    readonly canonicalUrl?: string;
    readonly channel?: string;
    readonly thumbnailUrl?: string;
  };
};

/** A probed sports request whose private input is acquired only for an active playback attempt. */
export type DeferredSportsSource = Omit<
  ConcreteResolvedSource,
  | "ffmpegInput"
  | "ffmpegInputHeaders"
  | "ffmpegInputOptions"
  | "audioInput"
  | "audioInputHeaders"
  | "audioInputOptions"
> & {
  readonly sportsRecipe: SportsPlaybackRecipe;
  readonly ffmpegInput?: never;
  readonly ffmpegInputHeaders?: never;
  readonly ffmpegInputOptions?: never;
  readonly audioInput?: never;
  readonly audioInputHeaders?: never;
  readonly audioInputOptions?: never;
};

export type ResolvedSource = ConcreteResolvedSource | DeferredSportsSource;

/** A queue entry: a requested source plus who asked for it. */
export type QueuedSource = {
  readonly display?: QueuedDisplay;
  readonly queuedAt?: number;
  readonly source: Source;
  readonly requesterId: UserId;
  /** Durable request row associated with this queue entry, when history is enabled. */
  readonly requestId?: string;
  /**
   * Already-resolved result from synchronous pre-validation at queue time (`/stream play`'s
   * yt-dlp call before acking). When present, the `resolving` state's actor returns it directly
   * instead of re-fetching — cleared after its first use so a later loop/requeue of the same item
   * re-resolves (a signed yt-dlp URL can expire by then).
   */
  readonly preResolved?: ResolvedSource;
};

export type PlaybackContext = {
  readonly guildId: GuildId;
  readonly channelId: ChannelId;
  readonly idleTimeoutMs: number;
  /** Wedge guards for the invoked actors — no state may hold a hung actor forever. */
  readonly wedgeTimeoutsMs: {
    readonly join: number;
    readonly resolve: number;
    readonly leave: number;
  };
  queue: QueuedSource[];
  current: QueuedSource | null;
  voice: VoiceHandle | null;
  resolved: ResolvedSource | null;
  loop: LoopMode;
  /** Desired volume in percent (0-200); applied to each stream and changeable live. */
  volume: number;
  lastError: string | null;
  lastErrorKind: ErrorKind | null;
  /** Increments each time a blocked (adult) source is rejected — lets the reporter shame once. */
  blockedNonce: number;
  /** Who requested the most recently blocked source (for the public shaming message). */
  lastBlockedRequester: UserId | null;
  /**
   * One-shot seek offset (seconds) applied to the first stream after a resume. Set from persisted
   * state at boot, consumed when the first item starts streaming, then zeroed so loops/replays start
   * from 0.
   */
  resumeSeekSeconds: number;
  /**
   * In-process recovery attempts spent on the CURRENT item (0 = first play). Drives the pipeline
   * ladder for the next attempt and bounds the retry loop; reset when the item ends, is skipped,
   * or playback stops. Orthogonal to the per-boot resume counter (MAX_RESUME_ATTEMPTS).
   */
  crashRetries: number;
  /** Provider renewal consumes retry budget without changing the encoder pipeline. */
  pipelineRetries: number;
  /** Natural stream completions distinguish a new loop run from pause, seek, and recovery. */
  completedStreams: number;
  /** One-shot crash/retry notice for the status reporter; null until the first crash. */
  crashNotice: CrashNotice | null;
  /** Captured stream position while paused; null in every other state. */
  pausedPositionSeconds: number | null;
  /** One-shot boot seed that pauses the first resumed item after voice joins. */
  startPaused: boolean;
};

export type AddEventPayload = {
  display?: QueuedDisplay;
  queuedAt?: number;
  source: Source;
  requesterId: UserId;
  preResolved?: ResolvedSource;
  requestId?: string;
};

export type PlaybackEvent =
  | {
      type: "ADD_BATCH";
      items: readonly QueuedSource[];
      placement: "queue" | "next" | "after-first";
    }
  | { type: "REPLACE_QUEUED"; index: number; source: Source }
  | ({ type: "ADD" } & AddEventPayload)
  | ({ type: "ADD_NEXT" } & AddEventPayload)
  | ({ type: "PLAY_NOW" } & AddEventPayload)
  | { type: "JOIN" }
  | { type: "LEAVE" }
  | { type: "PAUSE"; positionSeconds: number }
  | { type: "RESUME" }
  | { type: "RESTART" }
  | { type: "SKIP" }
  | { type: "STOP" }
  | { type: "REMOVE"; index: number }
  | { type: "CLEAR" }
  | { type: "MOVE"; from: number; to: number }
  | { type: "SHUFFLE" }
  | { type: "SET_LOOP"; mode: LoopMode }
  | { type: "SET_VOLUME"; volume: number }
  | {
      type: "CHANGE_SUBTITLES";
      subtitles: SubtitlePref | undefined;
      positionSeconds: number;
    }
  // Gateway-health events (COMMAND_GATEWAY_* / USERBOT_GATEWAY_*) are deliberately NOT part of
  // this union: gateway disruptions are observability-only (logs + metrics in command-bot /
  // streamer), and a SHUTDOWN event does not exist — shutdown tears sessions down directly via
  // `actor.stop()` + pool release (session-manager destroyAll).
  | DiscordTopologyEvent
  | ProducerHealthEvent;

export type PlaybackInput = {
  readonly guildId: GuildId;
  readonly channelId: ChannelId;
  readonly idleTimeoutMs: number;
  /** Queue to start with (resume) — the in-progress item, if any, goes at index 0. */
  readonly initialQueue?: QueuedSource[];
  /** Loop mode to start with (resume). */
  readonly initialLoop?: LoopMode;
  /** Volume to start with (resume). */
  readonly initialVolume?: number;
  /** One-shot seek (seconds) for the first streamed item (resume position). */
  readonly initialSeekSeconds?: number;
  /** Resume into a deliberately paused state instead of autoplaying after restart. */
  readonly initialPaused?: boolean;
  /** Wedge-timeout overrides (tests use small values; production takes the defaults). */
  readonly wedgeTimeoutsMs?: {
    readonly join?: number;
    readonly resolve?: number;
    readonly leave?: number;
  };
};

export type JoinVoiceInput = {
  readonly guildId: GuildId;
  readonly channelId: ChannelId;
};
export type ResolveSourceInput = {
  readonly source: Source;
  readonly preResolved?: ResolvedSource;
};
export type RunStreamInput = {
  readonly voice: VoiceHandle;
  readonly resolved: ResolvedSource;
  readonly volume: number;
  /** Offset (seconds) to start playback at — >0 only for the first item after a resume. */
  readonly seekSeconds: number;
  /** Pipeline for this attempt (the machine walks hw → hw-upload → sw across crash retries). */
  readonly pipelineMode: PipelineMode;
};
export type LeaveVoiceInput = { readonly voice: VoiceHandle };
import type { QueuedDisplay } from "@shepherdjerred/streambot/metadata/queued-display.ts";
