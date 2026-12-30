import { z } from "zod";
import {
  BotTokenSchema,
  UserIdSchema,
  UserTokenSchema,
} from "@shepherdjerred/streambot/types/ids.ts";
import { VOICE_WAKE_WINDOW_MS } from "@shepherdjerred/voice-assistant/constants.ts";

/** Local wake-word activation plus a one-shot, server-side OpenAI Realtime command turn. */
/**
 * Largest live rebuffer cushion (ms). A hold stops the pacers, which backpressures ffmpeg, so its
 * progress stops for about this long on top of however long the source was already dry. The stall
 * watchdog restarts a stream after `STALL_AFTER_SECONDS` (20 s) of no progress; half of it leaves
 * the other half for the starvation that opened the hold.
 */
export const LIVE_BUFFER_MAX_MS = 10_000;
export const LIVE_BUFFER_MIN_MS = 500;

export const VoiceConfigSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    /**
     * In-cluster `llm-gateway` (`LLM_GATEWAY_URL`, `LLM_GATEWAY_API_KEY`, `LLM_GATEWAY_CALLER`).
     * When present, every OpenAI call goes through it with the virtual key.
     */
    gateway: z
      .strictObject({
        url: z.url({ protocol: /^https?$/u }),
        apiKey: z.string().min(1),
        caller: z.string().min(1).optional(),
      })
      .optional(),
    /** Legacy direct OpenAI project key, used only when no gateway is configured. */
    openAiApiKey: z.string().min(1).optional(),
    assetsDir: z.string().min(1).default("/opt/streambot/voice"),
    runtime: z.enum(["auto", "native", "wasm"]).default("auto"),
    preRollMs: z.number().int().min(0).max(3000).default(VOICE_WAKE_WINDOW_MS),
    maxUtteranceMs: z.number().int().positive().max(15_000).default(15_000),
    transactionTimeoutMs: z
      .number()
      .int()
      .positive()
      .max(30_000)
      .default(30_000),
    capture: z
      .strictObject({
        enabled: z.boolean().default(false),
        bucket: z.string().min(1).optional(),
        endpoint: z.url().optional(),
        region: z.string().min(1).default("us-east-1"),
        forcePathStyle: z.boolean().default(true),
      })
      .default({
        enabled: false,
        region: "us-east-1",
        forcePathStyle: true,
      }),
  })
  .superRefine((voice, context) => {
    if (
      voice.enabled &&
      voice.gateway === undefined &&
      voice.openAiApiKey === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["gateway"],
        message:
          "LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY are required when voice is enabled",
      });
    }
    if (voice.capture.enabled && !voice.enabled) {
      context.addIssue({
        code: "custom",
        path: ["capture", "enabled"],
        message: "Voice capture cannot be enabled while voice is disabled",
      });
    }
    if (voice.capture.enabled && voice.capture.bucket === undefined) {
      context.addIssue({
        code: "custom",
        path: ["capture", "bucket"],
        message:
          "VOICE_CAPTURE_BUCKET is required when voice capture is enabled",
      });
    }
    if (voice.capture.enabled && voice.capture.endpoint === undefined) {
      context.addIssue({
        code: "custom",
        path: ["capture", "endpoint"],
        message: "S3_ENDPOINT is required when voice capture is enabled",
      });
    }
  });

/**
 * Runtime configuration. Parsed once at boot from the process environment and never read
 * directly elsewhere — every consumer takes a validated {@link Config}. Ids and tokens are
 * branded (parsed, not cast) at this boundary.
 */
export const ConfigSchema = z.strictObject({
  /** Plex is an optional server/credential bootstrap; artwork rollout is controlled by Flags. */
  plex: z
    .strictObject({
      baseUrl: z.url().refine((value) => {
        const url = new URL(value);
        return (
          ["http:", "https:"].includes(url.protocol) &&
          url.username === "" &&
          url.password === "" &&
          url.pathname === "/" &&
          url.search === "" &&
          url.hash === ""
        );
      }),
      token: z.string().min(1),
    })
    .optional(),
  scheduling: z
    .strictObject({
      token: z.string().min(32),
      port: z.number().int().min(1).max(65_535).default(8081),
    })
    .optional(),
  support: z
    .strictObject({
      url: z
        .url({ protocol: /^https?$/u })
        .refine((value) => {
          const url = new URL(value);
          return (
            url.username === "" &&
            url.password === "" &&
            url.pathname === "/" &&
            url.search === "" &&
            url.hash === ""
          );
        })
        .default("http://support.support.svc.cluster.local:7486"),
      token: z.string().min(32),
    })
    .optional(),
  web: z
    .strictObject({
      publicOrigin: z.url().refine((value) => {
        const url = new URL(value);
        return (
          url.origin === value &&
          (url.protocol === "https:" ||
            (url.protocol === "http:" &&
              ["localhost", "127.0.0.1"].includes(url.hostname)))
        );
      }),
      clientSecret: z.string().min(1),
      port: z.number().int().min(1).max(65_535).default(8080),
    })
    .optional(),
  discord: z.strictObject({
    /** Bot token for the command bot (discord.js) — handles slash commands in every server. */
    botToken: BotTokenSchema,
    /**
     * Pool of user tokens for the streamer userbots (@shepherdjerred/discord-user-gateway). Each token is a
     * distinct Discord account; a session acquires a free userbot that is a member of the requesting
     * guild. One userbot streams in at most one voice channel at a time, so the pool size bounds the
     * number of concurrent streams across all servers.
     */
    userTokens: z.array(UserTokenSchema).min(1),
    /** User ids permitted to run admin commands (stop/clear, and skip/remove of others). */
    adminIds: z.array(UserIdSchema).default([]),
    /**
     * Discord user IDs of peer userbots that share voice channels with this streamer (e.g.
     * Pokébot, Glitter Kart). Peer userbots are real Discord user accounts, so `user.bot`
     * is false for them — without this list the streamer would treat them as humans and
     * never leave an empty channel. The canonical list lives in homelab cdk8s and is
     * passed in via the `PEER_USERBOT_IDS` env (comma-separated).
     */
    peerUserbotIds: z.array(UserIdSchema).default([]),
  }),
  /** Browser service bootstrap/credential config; sports playback itself is gated by Flags. */
  browser: z
    .strictObject({
      baseUrl: z.url().optional(),
      token: z.string().min(1).optional(),
    })
    .default({}),
  library: z.strictObject({
    /** Writable directory scanned for ad-hoc videos. */
    videosDir: z.string().min(1),
    /** Read-only library roots (e.g. /media/movies, /media/tv). */
    mediaDirs: z.array(z.string().min(1)).default([]),
    /** Allowed video and audio file extensions (lowercase, no dot). */
    extensions: z
      .array(z.string().min(1))
      .default([
        "mkv",
        "mp4",
        "webm",
        "avi",
        "mov",
        "m4v",
        "flac",
        "mp3",
        "opus",
        "m4a",
        "wav",
        "ogg",
      ]),
  }),
  stream: z.strictObject({
    width: z.number().int().positive().default(1280),
    height: z.number().int().positive().default(720),
    /**
     * Output frame-rate cap, not a forced rate: a source plays at its own standard rate (23.976,
     * 25, 29.97, …) when that fits, and at an even fraction of it when it does not. Sources with no
     * recognisable rate play at exactly this. Non-integer caps (29.97) are allowed; Discord Go Live
     * tops out at 60. Bitrate does not scale with it.
     */
    fps: z.number().positive().max(60).default(30),
    bitrateKbps: z.number().int().positive().default(2000),
    bitrateAudioKbps: z.number().int().positive().default(128),
    /** Use Intel VAAPI hardware encoding (falls back to software if the device is unavailable). */
    hardwareAcceleration: z.boolean().default(true),
    vaapiDevice: z.string().min(1).default("/dev/dri/renderD128"),
    /**
     * Cap ffmpeg's input demux to this multiple of realtime. `1.0` = realtime (the producer matches
     * the 30 fps send loop; bounded JS-side buffers; no GC-driven stutter). Higher values let the
     * encoder run ahead, which on a 4K HDR remux accumulates 25 MB/s of buffer pressure and triggers
     * multi-hundred-ms major GC pauses on Bun. Unset the env var (or remove the config key) to
     * disable entirely — `positive()` validation rejects 0 and negative values.
     */
    readrate: z.number().positive().default(1),
    /**
     * Seconds of input demuxed at full speed before `readrate` pacing engages (ffmpeg's
     * `-readrate_initial_burst`; its built-in default is 0.5s). The send pacer forwards this
     * pre-roll into the Discord receiver's jitter buffer (which holds at most
     * `videoPlayoutDelayMaxMs` of it), giving the otherwise zero-margin
     * realtime pipeline a cushion: transient production dips (heavy-bitrate scenes on 4K HDR
     * remuxes) drain the cushion instead of stuttering playback, and `readrate` lets ffmpeg catch
     * back up to the wall-clock line afterwards. Bounded (a few MB of media), so it cannot recreate
     * the unbounded buffer growth / GC pauses that `readrate: 1` was introduced to fix.
     */
    readrateInitialBurst: z.number().positive().default(2.5),
    /**
     * Go Live jitter-buffer ceiling advertised to viewers through the RTP playout-delay extension
     * (minimum stays 0). libwebrtc receivers treat `min = 0, max <= 500 ms` as a low-latency
     * stream and render each frame the moment it decodes, so any delivery jitter or NACK
     * retransmit shows up as a visible hitch. The fork's 100 ms default suits an interactive game
     * stream, not a film. Above 500 ms the receiver smooths playout and grows its buffer, within
     * this bound, only as far as the measured network jitter requires. That headroom is also the
     * only place the `readrateInitialBurst` pre-roll can actually land.
     */
    videoPlayoutDelayMaxMs: z.number().int().min(0).max(40_950).default(1000),
    /**
     * Media, in milliseconds, the Go Live pacer rebuilds behind the live edge whenever a live
     * source (sports, LoL, yt-dlp `is_live`) runs dry. A live input never runs ahead of realtime,
     * so without this the first upstream stall leaves the pacer permanently behind and every HLS
     * segment goes out as a burst followed by a gap. Must exceed the source's segment duration
     * plus its playlist-poll jitter: Twitch serves 2 s segments, and ffmpeg polls a live playlist
     * up to one segment late. Each rebuffer is one freeze of about this length, then smooth
     * playback with that much cushion. Capped at {@link LIVE_BUFFER_MAX_MS} so a hold cannot
     * outlast the stall watchdog.
     */
    liveBufferMs: z
      .number()
      .int()
      .min(LIVE_BUFFER_MIN_MS)
      .max(LIVE_BUFFER_MAX_MS)
      .default(4000),
  }),
  voice: VoiceConfigSchema.default({
    enabled: false,
    assetsDir: "/opt/streambot/voice",
    runtime: "auto",
    preRollMs: VOICE_WAKE_WINDOW_MS,
    maxUtteranceMs: 15_000,
    transactionTimeoutMs: 30_000,
    capture: {
      enabled: false,
      region: "us-east-1",
      forcePathStyle: true,
    },
  }),
  subtitles: z.strictObject({
    /** Burn in subtitles by default when a track is found (per-request `subtitles:off` overrides). */
    enabled: z.boolean().default(true),
    /**
     * Language preference order (e.g. `en`, `eng`, `en-US`). Matched against sidecar/embedded/yt-dlp
     * track languages. Only a track in one of these languages (or with no language tag) is burned
     * automatically; when none match, playback has no subtitles until the user picks a track.
     */
    languages: z.array(z.string().min(1)).default(["en", "eng", "en-US"]),
    /** For yt-dlp sources: fall back to auto-generated captions when no human subtitles exist. */
    includeAutoGenerated: z.boolean().default(true),
    /**
     * Directory for caching extracted embedded subtitle tracks across plays and restarts (a
     * persistent volume in production). Extracting an embedded track from a large remux requires a
     * full demux pass (tens of seconds for a 4K Blu-ray); caching the result makes every repeat play
     * start instantly. Unset → no caching (each play re-extracts into the swept temp dir).
     */
    cacheDir: z.string().min(1).optional(),
  }),
  /** Resume state: persisted playback so a restart (deploy/crash) picks up where it left off. */
  state: z
    .strictObject({
      /** Directory holding the resume-state file — a persistent volume in production. */
      dir: z.string().min(1).default("/state"),
      /** Ignore resume state older than this many seconds (don't resume a long-dead movie). */
      resumeMaxAgeSeconds: z.number().int().positive().default(21_600),
    })
    .default({ dir: "/state", resumeMaxAgeSeconds: 21_600 }),
  /**
   * Auto-reconnect after Discord drops the voice session mid-stream (transient session loss —
   * NOT a deliberate 4014 disconnect, which is always respected). Retries re-acquire a userbot
   * and resume from the checkpointed position via the same machinery as boot resume.
   */
  reconnect: z
    .strictObject({
      /** Master switch: false restores stay-down behavior (logging/announcements remain). */
      enabled: z.boolean().default(true),
      /** Wait this long before each reconnect attempt (lets a late 4014 close code land). */
      delaySeconds: z.number().int().positive().default(5),
      /** Give up (preserving resume state for boot/manual resume) after this many attempts. */
      maxAttempts: z.number().int().positive().default(3),
    })
    .default({ enabled: true, delaySeconds: 5, maxAttempts: 3 }),
  /** Optional TMDB integration for movie/TV poster art on the now-playing embed (local files). */
  tmdb: z.strictObject({ apiKey: z.string().min(1) }).optional(),
  /**
   * The player card: the now-playing message rendered as a live embed with a progress bar and
   * button rows (skip/seek/volume/loop/shuffle/queue/subtitles/chapters). Disabling it restores
   * the plain one-shot `▶️ Now playing …` announcement with no components.
   */
  playerCard: z
    .strictObject({
      /** Master switch. `false` → plain-text now-playing announcements, no buttons. */
      enabled: z.boolean().default(true),
      /**
       * How often the card is re-rendered so the progress bar and elapsed timecode advance. Each
       * tick is at most one message edit per session, and the edit is skipped when the rendered
       * payload is unchanged. `0` disables ticking (the card still re-renders on state changes and
       * button presses).
       */
      tickMs: z.number().int().nonnegative().default(10_000),
      /**
       * Re-post the card once this many messages have been posted to the status channel beneath it,
       * so the controls don't scroll out of reach in a chatty channel. `0` disables re-posting.
       */
      repostAfterMessages: z.number().int().nonnegative().default(5),
    })
    .default({ enabled: true, tickMs: 10_000, repostAfterMessages: 5 }),
  /**
   * Pseudonymous product-usage events sent to the first-party analytics ingest service. `enabled`
   * mirrors the `streambot-usage-analytics-enabled` flag; the public project token and ingest URL
   * are deployment bootstrap. Startup fails when the flag is on and the destination is absent.
   */
  analytics: z
    .strictObject({
      enabled: z.boolean().default(true),
      destination: z
        .strictObject({
          projectToken: z.string().regex(/^sjw_[A-Za-z0-9]+$/u),
          apiHost: z.url(),
        })
        .optional(),
    })
    .default({ enabled: true }),
  /** Leave the voice channel after this many idle seconds. */
  idleTimeoutSeconds: z.number().int().positive().default(300),
  /** Maximum number of items to enqueue when expanding a playlist URL. */
  ytDlpPath: z.string().min(1).default("/usr/local/bin/yt-dlp"),
  ffmpegPath: z.string().min(1).default("ffmpeg"),
  /** ffprobe binary — chapter extraction, embedded subtitle detection, and source media probing. */
  ffprobePath: z.string().min(1).default("ffprobe"),
  /** Observability: Prometheus plus correlated Tempo traces and Loki logs. */
  observability: z
    .strictObject({
      /** Port for the `/metrics` endpoint. `0` disables the metrics server entirely. */
      metricsPort: z.number().int().nonnegative().default(9466),
      telemetry: z
        .strictObject({
          enabled: z.boolean().default(false),
          serviceName: z.string().min(1).default("streambot"),
          otlpEndpoint: z
            .url()
            .default(
              "http://alloy-gateway.alloy-gateway.svc.cluster.local:4318",
            ),
          lokiOtlpEndpoint: z
            .url()
            .default("http://loki-gateway.loki/otlp/v1/logs"),
        })
        .default({
          enabled: false,
          serviceName: "streambot",
          otlpEndpoint:
            "http://alloy-gateway.alloy-gateway.svc.cluster.local:4318",
          lokiOtlpEndpoint: "http://loki-gateway.loki/otlp/v1/logs",
        }),
    })
    .default({
      metricsPort: 9466,
      telemetry: {
        enabled: false,
        serviceName: "streambot",
        otlpEndpoint:
          "http://alloy-gateway.alloy-gateway.svc.cluster.local:4318",
        lokiOtlpEndpoint: "http://loki-gateway.loki/otlp/v1/logs",
      },
    }),
});

export type Config = z.infer<typeof ConfigSchema>;
