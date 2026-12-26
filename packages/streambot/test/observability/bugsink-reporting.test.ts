import { afterEach, describe, expect, it, vi } from "vitest";
import type * as SentryType from "@sentry/bun";
import { Client, Events } from "discord.js";

const { mockInit, mockCaptureException } = vi.hoisted(() => ({
  mockInit: vi.fn(),
  mockCaptureException: vi.fn(() => "event-id"),
}));

vi.mock("@sentry/bun", async (importOriginal) => {
  const actual = await importOriginal<typeof SentryType>();
  return { ...actual, init: mockInit, captureException: mockCaptureException };
});

import { initializeBugsink } from "@shepherdjerred/streambot/observability/bugsink.ts";
import { reportStall } from "@shepherdjerred/streambot/streamer/stall-report.ts";
import {
  VoiceRecoveryCoordinator,
  type RecoverableSession,
} from "@shepherdjerred/streambot/session/voice-recovery.ts";
import { registerGatewayHealthListeners } from "@shepherdjerred/streambot/discord/client-events.ts";
import {
  ChannelIdSchema,
  GuildIdSchema,
} from "@shepherdjerred/streambot/types/ids.ts";

describe("streambot Errors reporting", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("initializes Bugsink with shared scrubber and crash integrations", () => {
    const previousDsn = Bun.env["ERRORS_DSN"];
    Bun.env["ERRORS_DSN"] = "https://key@logging.sjer.red/7";
    try {
      const result = initializeBugsink();
      expect(result?.dsn).toBe("https://key@logging.sjer.red/7");
      expect(mockInit).toHaveBeenCalledWith(
        expect.objectContaining({
          dsn: "https://key@logging.sjer.red/7",
          enableOpenTelemetrySetup: false,
          beforeSend: expect.any(Function),
        }),
      );
    } finally {
      if (previousDsn === undefined) delete Bun.env["ERRORS_DSN"];
      else Bun.env["ERRORS_DSN"] = previousDsn;
    }
  });

  it("reports recovered stream stalls and ignores held stalls", () => {
    reportStall(
      {
        pipelineMode: "sw",
        transport: "music",
        lastMediaSeconds: 12,
        offsetSeconds: 0,
        reason: "no audio frame reached the voice connection",
        sendDropReason: "no-connection",
      },
      () => "hold",
    );
    expect(mockCaptureException).not.toHaveBeenCalled();

    reportStall(
      {
        pipelineMode: "hw",
        transport: "video",
        lastMediaSeconds: 45,
        offsetSeconds: 0,
        reason: "ffmpeg produced no output for 20s",
      },
      () => "recover",
    );
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "ffmpeg produced no output for 20s",
      }),
      {
        level: "error",
        tags: expect.objectContaining({
          component: "streamer",
          operation: "stream.stall",
          kind: "stall",
          transport: "video",
          pipeline: "hw",
        }),
        fingerprint: ["streambot-stream-stall", "video", "hw", "ffmpeg"],
      },
    );
  });

  it("reports unexpected voice session losses and reconnect exhaustion, skipping deliberate disconnects", async () => {
    const guildId = GuildIdSchema.parse("123456789012345678");
    const voiceChannelId = ChannelIdSchema.parse("223456789012345678");
    const makeSession = (
      closeInfo: { code: number; atMs: number; deliberate: boolean } | null,
      reconnectAttempts = 0,
    ): RecoverableSession => ({
      key: `${guildId}:${voiceChannelId}`,
      guildId,
      voiceChannelId,
      statusChannelId: null,
      entry: {
        userbot: {
          captureVoiceCloseSource: () => ({
            lastVoiceCloseInfo: () => closeInfo,
            release: vi.fn(),
          }),
        },
      },
      actor: { send: vi.fn() },
      reconnectAttempts,
      preserveStateOnTeardown: false,
      voiceRecoveryStarted: false,
      torndown: false,
    });

    const coordinator = new VoiceRecoveryCoordinator({
      reconnect: { enabled: true, delaySeconds: 60, maxAttempts: 2 },
      stateDir: "/tmp",
      announce: vi.fn<() => Promise<void>>().mockResolvedValue(),
      saveSnapshot: vi.fn<() => Promise<void>>().mockResolvedValue(),
      hasActiveSession: () => false,
      resumeOne: async () => "nothing",
    });

    // Deliberate 4014 disconnect should NOT report an error.
    await coordinator.beginRecovery(
      makeSession({ code: 4014, atMs: Date.now(), deliberate: true }),
    );
    expect(mockCaptureException).not.toHaveBeenCalled();

    // Unexpected voice drop reports voice.session_lost AND voice.reconnect_exhausted when attempts >= maxAttempts.
    await coordinator.beginRecovery(
      makeSession({ code: 4006, atMs: Date.now(), deliberate: false }, 2),
    );
    expect(mockCaptureException).toHaveBeenCalledTimes(2);
    expect(mockCaptureException).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        message: "voice connection dropped (close code 4006)",
      }),
      expect.objectContaining({
        tags: expect.objectContaining({
          component: "voice-recovery",
          operation: "voice.session_lost",
          guildId,
          channelId: voiceChannelId,
          closeCode: 4006,
        }),
      }),
    );
    expect(mockCaptureException).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        message: "voice reconnect attempts exhausted after 2 attempts",
      }),
      expect.objectContaining({
        tags: expect.objectContaining({
          component: "voice-recovery",
          operation: "voice.reconnect_exhausted",
          attempts: 2,
        }),
      }),
    );
    coordinator.cancelAll();
  });

  it("reports Discord command gateway errors and invalidation", async () => {
    const client = new Client({ intents: [] });
    try {
      registerGatewayHealthListeners(client);

      const gatewayErr = new Error("websocket failed");
      client.emit(Events.Error, gatewayErr);
      client.emit(Events.Invalidated);

      expect(mockCaptureException).toHaveBeenCalledTimes(2);
      expect(mockCaptureException).toHaveBeenNthCalledWith(1, gatewayErr, {
        level: "error",
        tags: {
          component: "discord-gateway",
          operation: "gateway.error",
        },
      });
      expect(mockCaptureException).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          message: "command gateway session invalidated",
        }),
        {
          level: "error",
          tags: {
            component: "discord-gateway",
            operation: "gateway.invalidated",
          },
          fingerprint: ["streambot-gateway-invalidated"],
        },
      );
    } finally {
      await client.destroy();
    }
  });
});
