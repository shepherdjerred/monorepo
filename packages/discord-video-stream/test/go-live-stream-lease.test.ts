import { describe, expect, test } from "vitest";
import { GoLiveStreamLease } from "../src/media/GoLiveStreamLease.ts";
import { createSeekablePlayer } from "../src/media/player.ts";

// Like player.test.ts, this file is outside the package's tsconfig `include`, so the loosely typed
// fakes below need not satisfy the real Streamer / connection types.

const HD = { codec: "H264", width: 1920, height: 1080, fps: 30 };

function makeConn() {
  const calls = { setPacketizer: [], advance: [], speaking: [], videoAttrs: [] };
  return {
    calls,
    videoCodec: undefined,
    setPacketizer(codec) {
      calls.setPacketizer.push(codec);
      this.videoCodec = codec;
    },
    advanceMediaClocks: (ms) => calls.advance.push(ms),
    mediaConnection: {
      setSpeaking: (v) => calls.speaking.push(v),
      setVideoAttributes: (enabled, attrs) => calls.videoAttrs.push(enabled ? attrs : false),
    },
  };
}

function makeStreamer() {
  const calls = { createStream: 0, stopStream: 0 };
  const conns = [];
  const voiceConnection = { streamConnection: undefined };
  return {
    calls,
    conns,
    voiceConnection,
    createStream: () => {
      calls.createStream++;
      const conn = makeConn();
      conns.push(conn);
      voiceConnection.streamConnection = { closed: false };
      return Promise.resolve(conn);
    },
    stopStream: () => {
      calls.stopStream++;
      voiceConnection.streamConnection = undefined;
    },
  };
}

function makeLease(streamer) {
  let now = 0;
  const transitions = [];
  const releases = [];
  const lease = new GoLiveStreamLease(streamer, {
    now: () => now,
    onTransition: (t) => transitions.push(t),
    onRelease: (r) => releases.push(r),
  });
  return {
    lease,
    transitions,
    releases,
    advance: (ms) => {
      now += ms;
    },
  };
}

describe("GoLiveStreamLease", () => {
  test("opens one stream and reuses it, advancing the media clocks over the idle gap", async () => {
    const streamer = makeStreamer();
    const { lease, transitions, advance } = makeLease(streamer);

    const first = await lease.acquire("H264");
    lease.configure(first, HD, 100);
    lease.detach();
    advance(1500);
    const second = await lease.acquire("H264");
    lease.configure(second, HD, 100);

    expect(second).toBe(first);
    expect(streamer.calls).toEqual({ createStream: 1, stopStream: 0 });
    expect(first.calls.setPacketizer).toEqual(["H264"]);
    expect(first.calls.advance).toEqual([1500]);
    expect(first.calls.videoAttrs).toEqual([{ width: 1920, height: 1080, fps: 30 }]);
    expect(transitions).toEqual([{ kind: "created" }, { kind: "reused", idleMs: 1500 }]);
  });

  test("renegotiates the video attributes on the live stream when the picture changes", async () => {
    const streamer = makeStreamer();
    const { lease, transitions } = makeLease(streamer);
    const conn = await lease.acquire("H264");
    lease.configure(conn, HD);
    lease.detach();

    const scope = { ...HD, height: 804, fps: 24 };
    lease.configure(await lease.acquire("H264"), scope);

    expect(streamer.calls).toEqual({ createStream: 1, stopStream: 0 });
    expect(conn.calls.setPacketizer).toEqual(["H264"]);
    expect(conn.calls.videoAttrs.at(-1)).toEqual({ width: 1920, height: 804, fps: 24 });
    expect(transitions.at(-1)).toEqual({ kind: "renegotiated", idleMs: 0, from: HD, to: scope });
  });

  test("recreates the stream, explicitly, when the next segment sends another codec", async () => {
    const streamer = makeStreamer();
    const { lease, transitions } = makeLease(streamer);
    lease.configure(await lease.acquire("H264"), HD);
    lease.detach();

    const next = await lease.acquire("H265");
    lease.configure(next, { ...HD, codec: "H265" });

    expect(streamer.calls).toEqual({ createStream: 2, stopStream: 1 });
    expect(next.calls.setPacketizer).toEqual(["H265"]);
    expect(transitions.at(-1)).toEqual({ kind: "recreated", reason: "codec-change" });
  });

  test("recreates a stream Discord closed underneath it", async () => {
    const streamer = makeStreamer();
    const { lease, transitions } = makeLease(streamer);
    lease.configure(await lease.acquire("H264"), HD);
    lease.detach();
    streamer.voiceConnection.streamConnection.closed = true;

    const next = await lease.acquire("H264");
    lease.configure(next, HD);

    expect(streamer.calls.createStream).toBe(2);
    expect(transitions.at(-1)).toEqual({ kind: "recreated", reason: "stream-lost" });
  });

  test("release ends the stream once and reports why", async () => {
    const streamer = makeStreamer();
    const { lease, releases } = makeLease(streamer);
    lease.configure(await lease.acquire("H264"), HD);

    lease.release("idle");
    lease.release("stop");

    expect(streamer.calls.stopStream).toBe(1);
    expect(releases).toEqual(["idle"]);
    expect(lease.active).toBe(false);
  });
});

describe("createSeekablePlayer with a stream lease", () => {
  function deps() {
    const attaches = [];
    return {
      attaches,
      deps: {
        prepareStream: () => ({
          command: { kill: () => {} },
          output: {},
          promise: new Promise(() => {}),
          controller: { volume: 1, setVolume: () => Promise.resolve(true) },
        }),
        attachPipeline: (conn, _streamer, _input, opts) => {
          attaches.push(opts);
          if (opts.configureConn) opts.configureVideo?.(conn, HD);
          return Promise.resolve({ done: new Promise(() => {}), destroy: () => {} });
        },
      },
    };
  }

  test("consecutive players share one stream; stopping a player keeps it up", async () => {
    const streamer = makeStreamer();
    const { lease, transitions } = makeLease(streamer);
    const fakes = deps();
    const options = {
      prepare: { videoCodec: "H264" },
      play: { type: "go-live" },
      streamLease: lease,
    };

    const first = createSeekablePlayer(streamer, "a.mkv", options, fakes.deps);
    await first.start();
    first.stop();
    const second = createSeekablePlayer(streamer, "b.mkv", options, fakes.deps);
    await second.start();
    second.stop();

    expect(streamer.calls).toEqual({ createStream: 1, stopStream: 0 });
    expect(fakes.attaches.map((a) => a.configureConn)).toEqual([true, true]);
    expect(transitions.map((t) => t.kind)).toEqual(["created", "reused"]);
    expect(lease.active).toBe(true);
  });

  test("without a lease the player still opens and stops its own stream", async () => {
    const streamer = makeStreamer();
    const fakes = deps();
    const player = createSeekablePlayer(
      streamer,
      "a.mkv",
      { play: { type: "go-live" } },
      fakes.deps,
    );
    await player.start();
    player.stop();

    expect(streamer.calls).toEqual({ createStream: 1, stopStream: 1 });
  });
});
