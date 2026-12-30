import { describe, expect, test } from "vitest";
import { PcmSink } from "#src/stream/pcm-sink.ts";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import type { EncoderHandles } from "@shepherdjerred/discord-stream-lifecycle/types";
import { GameStreamerBase } from "#src/stream/game-streamer-base.ts";
import { streamActive, runtimeGauge } from "#src/observability/metrics.ts";
import { contributeGauge } from "#src/observability/gauge-contribution.ts";
import type { AudioTransport } from "#src/stream/audio-transport.ts";

const silentLogger = {
  debug: () => {
    /* silent */
  },
  info: () => {
    /* silent */
  },
  warn: () => {
    /* silent */
  },
  error: () => {
    /* silent */
  },
};

// Minimal concrete subclass: buildEncoder is never invoked in these tests (they
// don't drive the machine to `streaming`, which needs a live voice connection),
// so it just satisfies the abstract contract.
class TestStreamer extends GameStreamerBase {
  pushFrame(): void {
    // not exercised here
  }

  protected buildEncoder(): Promise<EncoderHandles> {
    return Promise.reject(new Error("buildEncoder not used in this test"));
  }

  /** Test seam: attach a fake audio transport so teardown can be observed. */
  setAudioTransport(transport: AudioTransport): void {
    this.audioTransport = transport;
  }
}

function makeStreamer(): TestStreamer {
  return new TestStreamer({
    selfbotClient: new DiscordUserGatewayClient(),
    guildId: "guild-1",
    channelId: "channel-1",
    runtime: "test",
    logger: silentLogger,
  });
}

class LoggedInTestClient extends DiscordUserGatewayClient {
  override get user() {
    return {
      id: "300",
      username: "stream",
      tag: "stream",
      mfaEnabled: false,
    };
  }
}

// Read a single-series gauge's current value out of the shared registry.
async function gaugeValue(name: string): Promise<number | undefined> {
  const { registry } = await import("#src/observability/metrics.ts");
  const metrics = await registry.getMetricsAsJSON();
  const metric = metrics.find((m) => m.name === name);
  return metric?.values.find((entry) => entry.labels["runtime"] === "test")
    ?.value;
}

describe("GameStreamerBase", () => {
  test("shutdown cancels a pending voice handshake and releases its listeners", async () => {
    const client = new LoggedInTestClient();
    const baseline = client.listenerCount("raw");
    const streamer = new TestStreamer({
      selfbotClient: client,
      guildId: "100",
      channelId: "200",
      runtime: "test",
      logger: silentLogger,
    });
    try {
      await streamer.start();
      await streamer.shutdown();
      expect(client.listenerCount("raw")).toBe(baseline);
      expect(client.user.id).toBe("300");
    } finally {
      streamer.destroy();
    }
  });
  test("constructing and destroying an idle streamer preserves another live stream", async () => {
    const active = contributeGauge(runtimeGauge(streamActive, "test"), "sum");
    active.set(1);
    const idle = makeStreamer();
    try {
      expect(await gaugeValue("stream_active")).toBe(1);
      idle.destroy();
      expect(await gaugeValue("stream_active")).toBe(1);
    } finally {
      idle.destroy();
      active.close();
    }
  });
  test("starts idle: not streaming and the stream_active gauge reads 0", async () => {
    const streamer = makeStreamer();
    try {
      expect(streamer.isStreaming).toBe(false);
      // The snapshot subscription fires on start with a null frame sink.
      expect(await gaugeValue("stream_active")).toBe(0);
      // streamActive is the shared gauge the subscription drives.
      expect(streamActive).toBeDefined();
    } finally {
      streamer.destroy();
    }
  });

  test("pushAudio is a no-op while idle (no transport wired)", () => {
    const streamer = makeStreamer();
    try {
      expect(() => {
        streamer.pushAudio(Buffer.from([1, 2, 3, 4]));
      }).not.toThrow();
    } finally {
      streamer.destroy();
    }
  });

  test("start() and stop() resolve immediately (desired-state, fire-and-forget)", async () => {
    const streamer = makeStreamer();
    try {
      await expect(streamer.start()).resolves.toBeUndefined();
      await expect(streamer.stop()).resolves.toBeUndefined();
    } finally {
      streamer.destroy();
    }
  });

  test("destroy() tears down a wired audio transport", () => {
    const streamer = makeStreamer();
    let closed = 0;
    const fakeTransport: AudioTransport = {
      sink: new PcmSink(48, 4),
      source: "tcp://127.0.0.1:1",
      inputOptions: [],
      close: () => {
        closed++;
      },
    };
    streamer.setAudioTransport(fakeTransport);
    streamer.destroy();
    expect(closed).toBe(1);
  });

  test("session teardown leaves the pooled gateway client alive for reuse", async () => {
    let destroys = 0;
    class ThrowingClient extends DiscordUserGatewayClient {
      override destroy(): void {
        destroys++;
      }
    }
    const client = new ThrowingClient();
    const rawListeners = client.listenerCount("raw");
    const streamer = new TestStreamer({
      selfbotClient: client,
      guildId: "guild-1",
      channelId: "channel-1",
      runtime: "test",
      logger: silentLogger,
    });
    expect(client.listenerCount("raw")).toBe(rawListeners + 1);
    await streamer.shutdown();
    expect(destroys).toBe(0);
    expect(client.listenerCount("raw")).toBe(rawListeners);
  });
});
