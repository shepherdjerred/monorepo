import { describe, expect, test } from "vitest";
import {
  loadConfig,
  type EnvLookup,
} from "@shepherdjerred/streambot/config/index.ts";

const VALID: EnvLookup = {
  BOT_TOKEN: "bot-token",
  USER_TOKENS: "user-token-a, user-token-b",
  ADMIN_IDS: "160509172704739328, 160509172704739329",
  VIDEOS_DIR: "/home/bots/StreamBot/videos",
  MEDIA_DIRS: "/media/movies,/media/tv",
};

describe("loadConfig", () => {
  test("Plex bootstrap requires a credential and server origin together", () => {
    expect(loadConfig(VALID).plex).toBeUndefined();
    expect(
      loadConfig({ ...VALID, PLEX_BASE_URL: "", PLEX_TOKEN: "" }).plex,
    ).toBeUndefined();
    expect(
      loadConfig({
        ...VALID,
        PLEX_BASE_URL: "http://plex.test:32400",
        PLEX_TOKEN: "fixture",
      }).plex,
    ).toEqual({ baseUrl: "http://plex.test:32400", token: "fixture" });
    for (const extra of [
      { PLEX_BASE_URL: "http://plex.test" },
      { PLEX_TOKEN: "fixture" },
      {
        PLEX_BASE_URL: "http://username:password@plex.test",
        PLEX_TOKEN: "fixture",
      },
    ]) {
      expect(() => loadConfig({ ...VALID, ...extra })).toThrow(
        "Invalid streambot configuration",
      );
    }
  });
  test("parses a valid environment and applies defaults", () => {
    const config = loadConfig(VALID);
    // Branded ids/tokens are structurally strings — compare via String().
    expect(String(config.discord.botToken)).toBe("bot-token");
    expect(config.discord.userTokens.map(String)).toEqual([
      "user-token-a",
      "user-token-b",
    ]);
    expect(config.discord.adminIds.map(String)).toEqual([
      "160509172704739328",
      "160509172704739329",
    ]);
    expect(config.library.mediaDirs).toEqual(["/media/movies", "/media/tv"]);
    expect(config.library.extensions).toContain("mkv");
    expect(config.stream.width).toBe(1280);
    expect(config.stream.hardwareAcceleration).toBe(true);
    expect(config.stream.vaapiDevice).toBe("/dev/dri/renderD128");
    expect(config.idleTimeoutSeconds).toBe(300);
    expect(config.ytDlpPath).toBe("/usr/local/bin/yt-dlp");
    expect(config.voice).toEqual({
      enabled: false,
      assetsDir: "/opt/streambot/voice",
      runtime: "auto",
      preRollMs: 2000,
      maxUtteranceMs: 15_000,
      transactionTimeoutMs: 30_000,
      capture: {
        enabled: false,
        region: "us-east-1",
        forcePathStyle: true,
      },
    });
  });

  test("throws when a required value is missing", () => {
    const env = { ...VALID };
    delete env["BOT_TOKEN"];
    expect(() => loadConfig(env)).toThrow("Invalid streambot configuration");
  });

  test("throws when no user tokens are configured", () => {
    const env = { ...VALID };
    delete env["USER_TOKENS"];
    expect(() => loadConfig(env)).toThrow("Invalid streambot configuration");
  });

  test("overrides numeric stream settings from the environment", () => {
    const config = loadConfig({
      ...VALID,
      STREAM_FPS: "60",
      STREAM_HARDWARE_ACCELERATION: "true",
    });
    expect(config.stream.fps).toBe(60);
    expect(config.stream.hardwareAcceleration).toBe(true);
  });

  test("STREAM_FPS is a cap that may be fractional but not above Discord's 60", () => {
    expect(loadConfig({ ...VALID, STREAM_FPS: "29.97" }).stream.fps).toBe(
      29.97,
    );
    expect(() => loadConfig({ ...VALID, STREAM_FPS: "61" })).toThrow(
      "Invalid streambot configuration",
    );
  });

  test("defaults adminIds and mediaDirs to empty when unset", () => {
    const env = { ...VALID };
    delete env["ADMIN_IDS"];
    delete env["MEDIA_DIRS"];
    const config = loadConfig(env);
    expect(config.discord.adminIds).toEqual([]);
    expect(config.library.mediaDirs).toEqual([]);
  });

  test("defaults the resume-state config when unset", () => {
    const config = loadConfig(VALID);
    expect(config.state.dir).toBe("/state");
    expect(config.state.resumeMaxAgeSeconds).toBe(21_600);
  });

  test("reads STATE_DIR and RESUME_MAX_AGE_SECONDS from the environment", () => {
    const config = loadConfig({
      ...VALID,
      STATE_DIR: "/data/state",
      RESUME_MAX_AGE_SECONDS: "60",
    });
    expect(config.state.dir).toBe("/data/state");
    expect(config.state.resumeMaxAgeSeconds).toBe(60);
  });

  test("defaults the voice-reconnect config when unset", () => {
    const config = loadConfig(VALID);
    expect(config.reconnect).toEqual({
      enabled: true,
      delaySeconds: 5,
      maxAttempts: 3,
    });
  });

  test("reads STREAMER_RECONNECT_* from the environment", () => {
    const config = loadConfig({
      ...VALID,
      STREAMER_RECONNECT_ENABLED: "false",
      STREAMER_RECONNECT_DELAY_SECONDS: "2",
      STREAMER_RECONNECT_MAX_ATTEMPTS: "5",
    });
    expect(config.reconnect).toEqual({
      enabled: false,
      delaySeconds: 2,
      maxAttempts: 5,
    });
  });

  test("reads the llm-gateway credentials and accepts them for voice", () => {
    const config = loadConfig({
      ...VALID,
      VOICE_ASSISTANT_ENABLED: "true",
      LLM_GATEWAY_URL: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      LLM_GATEWAY_API_KEY: "gw_streambot_test_key",
      LLM_GATEWAY_CALLER: "streambot",
    });
    expect(config.voice.gateway).toEqual({
      url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      apiKey: "gw_streambot_test_key",
      caller: "streambot",
    });
    expect(config.voice.openAiApiKey).toBeUndefined();
  });

  test("a partially configured gateway fails startup", () => {
    expect(() =>
      loadConfig({
        ...VALID,
        LLM_GATEWAY_URL:
          "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      }),
    ).toThrow("LLM gateway is partially configured");
    expect(() =>
      loadConfig({
        ...VALID,
        LLM_GATEWAY_URL: "ftp://llm-gateway",
        LLM_GATEWAY_API_KEY: "gw_streambot_test_key",
      }),
    ).toThrow("Invalid streambot configuration");
  });

  test("requires gateway or legacy OpenAI credentials when voice is enabled", () => {
    expect(() =>
      loadConfig({ ...VALID, VOICE_ASSISTANT_ENABLED: "true" }),
    ).toThrow("Invalid streambot configuration");
    const config = loadConfig({
      ...VALID,
      VOICE_ASSISTANT_ENABLED: "true",
      OPENAI_API_KEY: "project-key",
    });
    expect(config.voice.enabled).toBe(true);
    expect(config.voice.openAiApiKey).toBe("project-key");
  });

  test("requires complete private capture storage configuration", () => {
    expect(() =>
      loadConfig({
        ...VALID,
        VOICE_ASSISTANT_ENABLED: "true",
        OPENAI_API_KEY: "openai-test-key",
        VOICE_CAPTURE_ENABLED: "true",
      }),
    ).toThrow("Invalid streambot configuration");

    const config = loadConfig({
      ...VALID,
      VOICE_ASSISTANT_ENABLED: "true",
      OPENAI_API_KEY: "openai-test-key",
      VOICE_CAPTURE_ENABLED: "true",
      VOICE_CAPTURE_BUCKET: "streambot-voice-captures",
      S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: "test-access-key",
      AWS_SECRET_ACCESS_KEY: "test-secret-key",
    });
    expect(config.voice.capture).toEqual({
      enabled: true,
      bucket: "streambot-voice-captures",
      endpoint: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
      region: "us-east-1",
      forcePathStyle: true,
    });
  });
});

describe("empty environment variables", () => {
  test("an explicitly-empty OPENAI_API_KEY is treated as unset", () => {
    // `openAiApiKey` is `z.string().min(1).optional()`, so passing "" straight
    // through fails validation and crashes startup — on deployments that never
    // enable voice at all, which is what makes it a real foot-gun.
    const config = loadConfig({ ...VALID, OPENAI_API_KEY: "" });

    expect(config.voice.openAiApiKey).toBeUndefined();
    expect(config.voice.enabled).toBe(false);
  });

  test("an explicitly-empty VOICE_ASSETS_DIR falls back to the default", () => {
    // `.default()` only applies to undefined, so "" would reach `.min(1)` and
    // throw rather than yielding the default.
    const config = loadConfig({ ...VALID, VOICE_ASSETS_DIR: "" });

    expect(config.voice.assetsDir).toBe("/opt/streambot/voice");
  });

  test("a real OPENAI_API_KEY still comes through", () => {
    const config = loadConfig({
      ...VALID,
      OPENAI_API_KEY: "sk-not-a-real-key",
    });

    expect(config.voice.openAiApiKey).toBe("sk-not-a-real-key");
  });
});
