import { z } from "zod";
import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import {
  ConfigSchema,
  type Config,
} from "@shepherdjerred/streambot/config/schema.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

/** Environment lookup. Defaults to {@link Bun.env}; injectable for tests. */
export type EnvLookup = Record<string, string | undefined>;

function list(value: string | undefined): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
}

function num(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function str(value: string | undefined): string | undefined {
  // An explicitly-empty environment variable means "unset", not "the empty
  // string". Several schema fields are `.min(1)`, so passing "" through fails
  // validation and crashes startup — including on deployments that never turn
  // the corresponding feature on. A `.default()` does not rescue it either,
  // since defaults only apply to undefined.
  return value === undefined || value === "" ? undefined : value;
}

function bool(value: string | undefined): boolean | undefined {
  return value === undefined ? undefined : value.toLowerCase() === "true";
}

/**
 * Strict variant for the production voice kill switch: a misspelled or oddly-formatted value
 * ("tru", "1", " true") must fail startup loudly, not silently disable the only rollout and
 * rollback control.
 */
function strictBool(
  name: string,
  value: string | undefined,
): boolean | undefined {
  if (value === undefined || value === "") return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be exactly "true" or "false", got: ${value}`);
}

/**
 * Build the raw config object from environment variables and validate it with Zod. Throws with
 * a readable, aggregated message if the environment is misconfigured (fail fast at the boundary).
 */
function browserConfigFromEnv(env: Record<string, string | undefined>) {
  return {
    baseUrl: str(env["BROWSER_URL"]),
    token: str(env["BROWSER_TOKEN_STREAMBOT"] ?? env["BROWSER_TOKEN"]),
  };
}

function supportConfigFromEnv(env: EnvLookup) {
  const token = str(env["SUPPORT_STREAMBOT_TOKEN"]);
  const url = str(env["SUPPORT_URL"]);
  return token === undefined && url === undefined ? undefined : { token, url };
}

export function loadConfig(env: EnvLookup = Bun.env): Config {
  const raw = {
    scheduling:
      str(env["STREAMBOT_SCHEDULER_TOKEN"]) === undefined
        ? undefined
        : {
            token: str(env["STREAMBOT_SCHEDULER_TOKEN"]),
            port: num(env["STREAMBOT_INTERNAL_PORT"]),
          },
    plex:
      str(env["PLEX_BASE_URL"]) === undefined &&
      str(env["PLEX_TOKEN"]) === undefined
        ? undefined
        : { baseUrl: str(env["PLEX_BASE_URL"]), token: str(env["PLEX_TOKEN"]) },
    support: supportConfigFromEnv(env),
    web:
      str(env["WEB_PUBLIC_ORIGIN"]) === undefined &&
      str(env["DISCORD_CLIENT_SECRET"]) === undefined
        ? undefined
        : {
            publicOrigin: str(env["WEB_PUBLIC_ORIGIN"]),
            clientSecret: str(env["DISCORD_CLIENT_SECRET"]),
            port:
              env["WEB_PORT"] === undefined
                ? undefined
                : Number(env["WEB_PORT"]),
          },
    discord: {
      botToken: env["BOT_TOKEN"],
      userTokens: list(env["USER_TOKENS"]),
      adminIds: list(env["ADMIN_IDS"]),
      peerUserbotIds: list(env["PEER_USERBOT_IDS"]),
    },
    browser: browserConfigFromEnv(env),
    library: {
      videosDir: env["VIDEOS_DIR"],
      mediaDirs: list(env["MEDIA_DIRS"]),
      extensions: list(env["VIDEO_EXTENSIONS"]),
    },
    stream: {
      width: num(env["STREAM_WIDTH"]),
      height: num(env["STREAM_HEIGHT"]),
      fps: num(env["STREAM_FPS"]),
      bitrateKbps: num(env["STREAM_BITRATE_KBPS"]),
      bitrateAudioKbps: num(env["STREAM_BITRATE_AUDIO_KBPS"]),
      hardwareAcceleration: bool(env["STREAM_HARDWARE_ACCELERATION"]),
      vaapiDevice: env["VAAPI_DEVICE"],
      readrate: num(env["STREAM_READRATE"]),
      readrateInitialBurst: num(env["STREAM_READRATE_INITIAL_BURST"]),
      liveBufferMs: num(env["STREAM_LIVE_BUFFER_MS"]),
    },
    voice: {
      enabled: strictBool(
        "VOICE_ASSISTANT_ENABLED",
        env["VOICE_ASSISTANT_ENABLED"],
      ),
      gateway: providerCredentialsFromEnv(env, { workload: "streambot-voice" })
        .gateway,
      openAiApiKey: str(env["OPENAI_API_KEY"]),
      assetsDir: str(env["VOICE_ASSETS_DIR"]),
      runtime: env["VOICE_KWS_RUNTIME"],
      preRollMs: num(env["VOICE_PRE_ROLL_MS"]),
      maxUtteranceMs: num(env["VOICE_MAX_UTTERANCE_MS"]),
      transactionTimeoutMs: num(env["VOICE_TRANSACTION_TIMEOUT_MS"]),
      capture: {
        enabled: strictBool(
          "VOICE_CAPTURE_ENABLED",
          env["VOICE_CAPTURE_ENABLED"],
        ),
        bucket: str(env["VOICE_CAPTURE_BUCKET"]),
        endpoint: str(env["S3_ENDPOINT"]),
        region: str(env["AWS_REGION"]),
        forcePathStyle: strictBool(
          "S3_FORCE_PATH_STYLE",
          env["S3_FORCE_PATH_STYLE"],
        ),
      },
    },
    subtitles: {
      enabled: bool(env["SUBTITLES_ENABLED"]),
      languages: list(env["SUBTITLE_LANGUAGES"]),
      includeAutoGenerated: bool(env["SUBTITLES_INCLUDE_AUTO_GENERATED"]),
      cacheDir: env["SUBS_CACHE_DIR"],
    },
    state: {
      dir: env["STATE_DIR"],
      resumeMaxAgeSeconds: num(env["RESUME_MAX_AGE_SECONDS"]),
    },
    reconnect: {
      enabled: bool(env["STREAMER_RECONNECT_ENABLED"]),
      delaySeconds: num(env["STREAMER_RECONNECT_DELAY_SECONDS"]),
      maxAttempts: num(env["STREAMER_RECONNECT_MAX_ATTEMPTS"]),
    },
    tmdb:
      env["TMDB_API_KEY"] === undefined
        ? undefined
        : { apiKey: env["TMDB_API_KEY"] },
    playerCard: {
      enabled: bool(env["PLAYER_CARD_ENABLED"]),
      tickMs: num(env["PLAYER_CARD_TICK_MS"]),
      repostAfterMessages: num(env["PLAYER_CARD_REPOST_AFTER_MESSAGES"]),
    },
    analytics: {
      enabled: strictBool(
        "USAGE_ANALYTICS_ENABLED",
        env["USAGE_ANALYTICS_ENABLED"],
      ),
      destination:
        str(env["ANALYTICS_WRITE_TOKEN"]) === undefined &&
        str(env["ANALYTICS_INGEST_URL"]) === undefined
          ? undefined
          : {
              projectToken: str(env["ANALYTICS_WRITE_TOKEN"]),
              apiHost: str(env["ANALYTICS_INGEST_URL"]),
            },
    },
    idleTimeoutSeconds: num(env["IDLE_TIMEOUT_SECONDS"]),
    ytDlpPath: env["YT_DLP_PATH"],
    ffmpegPath: env["FFMPEG_PATH"],
    ffprobePath: env["FFPROBE_PATH"],
    observability: {
      metricsPort: num(env["METRICS_PORT"]),
      telemetry: {
        enabled: strictBool("TELEMETRY_ENABLED", env["TELEMETRY_ENABLED"]),
        serviceName:
          str(env["OTEL_SERVICE_NAME"]) ?? str(env["TELEMETRY_SERVICE_NAME"]),
        otlpEndpoint:
          str(env["OTEL_EXPORTER_OTLP_ENDPOINT"]) ?? str(env["OTLP_ENDPOINT"]),
        lokiOtlpEndpoint: str(env["LOKI_OTLP_ENDPOINT"]),
      },
    },
  };

  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = z.flattenError(parsed.error);
    logger.error("Invalid streambot configuration", { issues });
    throw new Error("Invalid streambot configuration", { cause: parsed.error });
  }
  if (
    parsed.data.voice.capture.enabled &&
    (str(env["AWS_ACCESS_KEY_ID"]) === undefined ||
      str(env["AWS_SECRET_ACCESS_KEY"]) === undefined)
  ) {
    logger.error("Invalid streambot configuration", {
      issues: {
        voiceCapture:
          "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required when voice capture is enabled",
      },
    });
    throw new Error("Invalid streambot configuration");
  }
  return parsed.data;
}
