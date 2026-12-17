import Log from "debug-level";
import type { Readable } from "node:stream";
import type { Streamer } from "../client/index.js";
import type { WebRtcConnWrapper } from "../client/voice/WebRtcWrapper.js";
import type { GoLiveStreamLease, GoLiveVideoFormat } from "./GoLiveStreamLease.js";
import {
  attachPipeline as defaultAttachPipeline,
  mergePlayStreamOptions,
  prepareStream as defaultPrepareStream,
  type AttachedPipeline,
  type PlayStreamOptions,
  type PrepareStreamOptions,
} from "./newApi.js";

/**
 * Injectable seams, defaulted to the real implementations. Tests pass fakes so the player's state
 * machine (start/seek/stop/natural-end/failure) can be exercised without ffmpeg or a live
 * connection.
 */
export type SeekablePlayerDeps = {
  prepareStream: typeof defaultPrepareStream;
  attachPipeline: typeof defaultAttachPipeline;
};

export type SeekablePlayerOptions = {
  prepare?: Partial<PrepareStreamOptions>;
  play?: Partial<PlayStreamOptions>;
  /**
   * How long to wait for the ffmpeg process to settle after the output pipeline drains before
   * declaring a natural end anyway. Output drain alone cannot distinguish a real end of media from
   * a crashed ffmpeg whose pipe closed early — the exit outcome decides. ffmpeg settles within
   * milliseconds of its pipe closing, so the timeout only guards a wedged process (never settle →
   * never finish). Default 5000.
   */
  ffmpegSettleTimeoutMs?: number;
  /**
   * Go Live only: send on a stream the caller keeps open across players instead of opening one in
   * `start()` and stopping it when this player ends. The player then never stops the stream; it
   * only tells the lease it stopped sending. The lease's owner decides when the stream ends.
   */
  streamLease?: GoLiveStreamLease;
};

type FfmpegSettle =
  | { kind: "exited" }
  | { kind: "failed"; err: unknown }
  | { kind: "timeout" };

function settleFfmpeg(
  promise: Promise<void>,
  timeoutMs: number,
): Promise<FfmpegSettle> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ kind: "timeout" });
    }, timeoutMs);
    timer.unref();
    promise.then(
      () => {
        clearTimeout(timer);
        resolve({ kind: "exited" });
      },
      (err: unknown) => {
        clearTimeout(timer);
        resolve({ kind: "failed", err });
      },
    );
  });
}

export type Player = {
  /** Open the Go-Live stream and begin playing from the initial offset. Resolves once attached. */
  start: () => Promise<void>;
  /** Seek to an absolute offset (seconds) by restarting ffmpeg with `-ss`, keeping the stream up. */
  seek: (seconds: number) => Promise<void>;
  /** Set the live volume (0..1, the underlying zmq scale). False when no segment is active. */
  setVolume: (volume: number) => Promise<boolean>;
  /** Stop playback and tear down the connection. */
  stop: () => void;
  /** Resolves on natural end of media or explicit stop; rejects on a stream/ffmpeg failure. */
  readonly finished: Promise<void>;
  /** Current playback start offset in seconds (the last seek target, or the initial offset). */
  readonly position: number;
};

/**
 * A seekable wrapper around {@link defaultPrepareStream} + {@link defaultAttachPipeline}.
 *
 * `@dank074/discord-video-stream` has no live seek, so `seek()` restarts ffmpeg at a new `-ss`
 * offset. The key property of this player is that it does so **without tearing down the Go-Live
 * connection**: the connection (and its RTP packetizer, hence RTP timestamp continuity) is created
 * once and reused; only the per-source demuxer + `VideoStream`/`AudioStream` are rebuilt. Viewers
 * see a seek, not a stream restart.
 */
export function createSeekablePlayer(
  streamer: Streamer,
  input: string | Readable,
  options: SeekablePlayerOptions = {},
  deps: Partial<SeekablePlayerDeps> = {},
): Player {
  const prepareStream = deps.prepareStream ?? defaultPrepareStream;
  const attachPipeline = deps.attachPipeline ?? defaultAttachPipeline;
  const log = new Log("seekablePlayer");

  const mergedPlay = mergePlayStreamOptions(options.play ?? {});
  const playType = mergedPlay.type;
  const ffmpegSettleTimeoutMs = options.ffmpegSettleTimeoutMs ?? 5000;
  const streamLease = playType === "go-live" ? options.streamLease : undefined;

  let conn: WebRtcConnWrapper | undefined;
  let connConfigured = false;
  // Monotonic token: every start/seek/stop bumps it so stale async continuations from a superseded
  // segment can detect they've been replaced and bail out.
  let generation = 0;
  let stopped = false;
  let positionSeconds = Math.max(0, Math.floor(options.prepare?.startTime ?? 0));

  let currentAbort: AbortController | undefined;
  let currentController: { setVolume: (v: number) => Promise<boolean> } | undefined;
  let currentPipeline: AttachedPipeline | undefined;

  let resolveFinished!: () => void;
  let rejectFinished!: (err: unknown) => void;
  const finished = new Promise<void>((resolve, reject) => {
    resolveFinished = resolve;
    rejectFinished = reject;
  });
  let settled = false;
  const succeed = () => {
    if (settled) return;
    settled = true;
    resolveFinished();
  };
  const fail = (err: unknown) => {
    if (settled) return;
    settled = true;
    rejectFinished(err instanceof Error ? err : new Error(String(err)));
  };

  function teardownConn() {
    if (!conn) return;
    // A "voice" segment never opened anything: it borrowed the shared voice connection, which the
    // consumer also uses for its own audio, so there is nothing here it may take back. Clearing the
    // speaking flag or the video attributes would be reaching into somebody else's state — see the
    // ownership note on PlayStreamOptions.type.
    if (playType === "voice") return;
    // A leased stream outlives this player: keep it up, frozen on the last frame, for the next one.
    if (streamLease !== undefined) {
      streamLease.detach();
      return;
    }
    if (playType === "go-live") streamer.stopStream();
    else streamer.signalVideo(false);
    conn.mediaConnection.setSpeaking(false);
    conn.mediaConnection.setVideoAttributes(false);
  }

  async function runSegment(
    startSeconds: number,
    initial = false,
  ): Promise<void> {
    if (!conn) throw new Error("runSegment called before the connection was created");
    const gen = ++generation;

    // Tear down the previous segment's ffmpeg + pipeline (its rejections are ignored via gen check).
    currentAbort?.abort();
    currentPipeline?.destroy();
    currentPipeline = undefined;

    const abort = new AbortController();
    currentAbort = abort;

    const prepareOptions: Partial<PrepareStreamOptions> = {
      ...(options.prepare ?? {}),
    };
    delete prepareOptions.startTime;
    if (startSeconds > 0) prepareOptions.startTime = startSeconds;

    const { promise, controller, output } = prepareStream(
      input,
      prepareOptions,
      abort.signal,
    );
    if (gen !== generation) {
      abort.abort();
      return;
    }
    currentController = controller;
    positionSeconds = startSeconds;

    // Surface ffmpeg failures — but not aborts (seek/stop) or superseded generations.
    promise.catch((err: unknown) => {
      if (gen !== generation || stopped || abort.signal.aborted) return;
      log.error({ err }, "ffmpeg failed");
      fail(err);
    });

    let pipeline: AttachedPipeline;
    try {
      const normalizeTimestamps = prepareOptions.normalizeTimestamps;
      pipeline = await attachPipeline(
        conn,
        streamer,
        output,
        {
          ...mergedPlay,
          ...(normalizeTimestamps === true
            ? { format: "matroska" as const, normalizeTimestamps: true }
            : normalizeTimestamps === false
              ? { normalizeTimestamps: false }
              : {}),
          configureConn: !connConfigured,
          ...(streamLease === undefined
            ? {}
            : {
                configureVideo: (leased: WebRtcConnWrapper, format: GoLiveVideoFormat) => {
                  streamLease.configure(leased, format, mergedPlay.videoPlayoutDelayMaxMs);
                },
              }),
        },
        abort.signal,
      );
    } catch (err) {
      if (gen !== generation || stopped) return;
      if (initial) {
        // A failed FIRST attach is a startup/graph-init failure (e.g. a VAAPI device/filter the
        // GPU lacks), not a mid-stream crash. Mark the player inert, abort the paired ffmpeg (its
        // `promise.catch` above is guarded on `stopped`/`abort.signal.aborted`, so it won't also
        // settle `finished`), and TEAR DOWN the just-opened Go-Live connection before rejecting —
        // otherwise the caller's immediate software fallback opens a second stream while this dead
        // one is still up, leaking the connection or blocking the fallback's attach. Reject
        // `start()` so the caller keeps this on the immediate software fallback instead of the
        // slower mid-stream recovery ladder. `finished` is intentionally left unsettled: nobody
        // awaits it once `start()` rejects and the player is discarded.
        stopped = true;
        abort.abort();
        teardownConn();
        throw err;
      }
      // A replacement attach failure leaves no playable segment: the previous pipeline was
      // already superseded above. Reject both seek() (so the caller does not report success) and
      // finished (so the playback owner enters its crash-recovery path), and tear down the paired
      // ffmpeg/Go-Live resources immediately.
      stopped = true;
      abort.abort();
      teardownConn();
      fail(err);
      throw err;
    }
    if (gen !== generation) {
      pipeline.destroy();
      abort.abort();
      return;
    }
    connConfigured = true;
    currentPipeline = pipeline;

    pipeline.done
      .then(async () => {
        // Output drained for THIS segment. Superseded (seek) or stopped segments are ignored;
        // their replacement drives playback. Drain alone cannot distinguish natural end of media
        // from a crashed ffmpeg whose closed pipe drained through the demuxer — the ffmpeg exit
        // outcome decides, so wait for it before settling `finished`.
        if (gen !== generation || stopped) return;
        const outcome = await settleFfmpeg(promise, ffmpegSettleTimeoutMs);
        if (gen !== generation || stopped) return;
        if (outcome.kind === "failed" && !abort.signal.aborted) {
          log.error({ err: outcome.err }, "ffmpeg failed after output drain");
          teardownConn();
          fail(outcome.err);
          return;
        }
        if (outcome.kind === "timeout") {
          // Output drained but ffmpeg never exited: a wedged process, not a natural end. Treating
          // it as EOF would tear the Discord connection down while leaving ffmpeg (and its pending
          // promise) alive — an orphan that can run alongside a retry or the next item. Abort it and
          // surface a failure so the outcome is classified (retry/next), not reported as a clean end.
          log.warn(
            { timeoutMs: ffmpegSettleTimeoutMs },
            "ffmpeg did not settle after output drain; aborting wedged process",
          );
          abort.abort();
          teardownConn();
          fail(
            new Error(
              `ffmpeg did not settle within ${String(ffmpegSettleTimeoutMs)}ms after output drain`,
            ),
          );
          return;
        }
        teardownConn();
        succeed();
      })
      .catch((err: unknown) => {
        // Rejection paths: aborted by a seek/stop (the new segment or stop() owns the outcome),
        // or a demuxer error surfaced through the pipeline — the latter is a real failure.
        if (gen !== generation || stopped || abort.signal.aborted) return;
        log.error({ err }, "pipeline failed");
        teardownConn();
        fail(err);
      });
  }

  return {
    get finished() {
      return finished;
    },
    get position() {
      return positionSeconds;
    },
    async start() {
      if (stopped) return;
      if (streamLease !== undefined) {
        conn = await streamLease.acquire(options.prepare?.videoCodec);
      } else if (playType === "go-live") {
        conn = await streamer.createStream();
      } else {
        if (!streamer.voiceConnection)
          throw new Error("Bot is not connected to a voice channel");
        conn = streamer.voiceConnection.webRtcConn;
        // "camera" announces video on the shared voice connection; "voice" announces nothing,
        // because it sends nothing but audio and the connection is not its to reconfigure.
        if (playType === "camera") streamer.signalVideo(true);
      }
      // `initial: true` — a failed first attach rejects here (startup/graph-init failure) instead of
      // being swallowed into `finished`, so callers can distinguish it from a mid-stream crash.
      await runSegment(positionSeconds, true);
    },
    async seek(seconds: number) {
      if (stopped || !conn) return;
      await runSegment(Math.max(0, Math.floor(seconds)));
    },
    async setVolume(volume: number) {
      return currentController ? currentController.setVolume(volume) : false;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      generation++;
      currentAbort?.abort();
      currentPipeline?.destroy();
      currentPipeline = undefined;
      teardownConn();
      succeed();
    },
  };
}
