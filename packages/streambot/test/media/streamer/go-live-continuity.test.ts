import { describe, expect, test } from "vitest";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import {
  GoLiveStreamLease,
  Streamer,
  VoiceConnection,
} from "@shepherdjerred/discord-video-stream";
import { StreambotStreamer } from "@shepherdjerred/streambot/streamer/streamer.ts";
import type {
  PlayerFactory,
  StreamerLike,
} from "@shepherdjerred/streambot/streamer/streamer-types.ts";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import type {
  ResolvedSource,
  RunStreamInput,
} from "@shepherdjerred/streambot/machine/types.ts";
import {
  STREAMER_USER_TOKEN as USER_TOKEN,
  STREAMER_VOICE as VOICE,
  streamerEnv as env,
} from "./streamer-test-fixtures.ts";

const MOVIE: ResolvedSource = {
  title: "Movie",
  ffmpegInput: "/videos/movie.mkv",
  mediaKind: "video",
  chapters: [],
};
const SONG: ResolvedSource = {
  title: "Song",
  ffmpegInput: "/music/song.flac",
  mediaKind: "music",
  chapters: [],
};

/** Discord's side of a Go Live stream: counts opens and closes, never touches the network. */
function fakeStreamHost() {
  const calls = { createStream: 0, stopStream: 0 };
  const conn = new VoiceConnection(
    new Streamer(new DiscordUserGatewayClient()),
    "guild",
    "bot",
    "channel",
    () => {
      /* no network */
    },
  ).webRtcConn;
  const voiceConnection: {
    streamConnection: { closed: boolean } | undefined;
  } = { streamConnection: undefined };
  return {
    calls,
    voiceConnection,
    createStream: () => {
      calls.createStream += 1;
      voiceConnection.streamConnection = { closed: false };
      return Promise.resolve(conn);
    },
    stopStream: () => {
      calls.stopStream += 1;
      voiceConnection.streamConnection = undefined;
    },
  };
}

type Segment = {
  readonly startTime: number | undefined;
  readonly leased: boolean;
  end: () => void;
};

/**
 * A player that drives the lease the way the fork's player does — acquire on start, detach when it
 * stops sending — so these tests pin the streamer's wiring: which segments share a lease, and who
 * ends the stream.
 */
function leaseAwarePlayers() {
  const segments: Segment[] = [];
  const factory: PlayerFactory = (_streamer, _input, options) => {
    const finished = Promise.withResolvers<null>();
    const lease = options?.streamLease;
    const end = () => {
      lease?.detach();
      finished.resolve(null);
    };
    segments.push({
      startTime: options?.prepare?.startTime,
      leased: lease !== undefined,
      end,
    });
    return {
      start: async () => {
        await lease?.acquire(options?.prepare?.videoCodec);
      },
      seek: () => Promise.resolve(),
      setVolume: () => Promise.resolve(true),
      stop: end,
      finished: (async () => {
        await finished.promise;
      })(),
      position: 0,
    };
  };
  return { factory, segments };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

function harness() {
  const host = fakeStreamHost();
  const players = leaseAwarePlayers();
  const streamer = new StreambotStreamer(
    USER_TOKEN,
    loadConfig(env({ STREAM_HARDWARE_ACCELERATION: "false" })),
    Date.now,
    {
      createPlayer: players.factory,
      createGoLiveLease: () => new GoLiveStreamLease(host),
    },
  );
  const play = async (
    resolved: ResolvedSource,
    seekSeconds = 0,
    target: StreamerLike = streamer,
  ) => {
    const controller = new AbortController();
    const input: RunStreamInput = {
      voice: VOICE,
      resolved,
      volume: 100,
      seekSeconds,
      pipelineMode: "sw",
    };
    const run = target.runStream(input, controller.signal);
    await flush();
    return { run, abort: () => controller.abort() };
  };
  return { host, players, streamer, play };
}

function lastSegment(segments: readonly Segment[]): Segment {
  const segment = segments.at(-1);
  if (segment === undefined) throw new Error("no segment started");
  return segment;
}

describe("Go Live continuity across segments", () => {
  test("the next video reuses the stream: no stop or create between items", async () => {
    const { host, players, play } = harness();
    const first = await play(MOVIE);
    lastSegment(players.segments).end();
    await first.run;
    const second = await play({ ...MOVIE, title: "Sequel" });
    lastSegment(players.segments).end();
    await second.run;

    expect(players.segments.map((segment) => segment.leased)).toEqual([
      true,
      true,
    ]);
    expect(host.calls).toEqual({ createStream: 1, stopStream: 0 });
  });

  test("a subtitle change reuses the stream and resumes at the position", async () => {
    const { host, players, play } = harness();
    const first = await play(MOVIE, 0);
    // CHANGE_SUBTITLES aborts the running segment and re-resolves at the current position.
    first.abort();
    await first.run;
    const restarted = await play(
      { ...MOVIE, subtitle: { kind: "text", path: "/subs/en.srt" } },
      754,
    );

    expect(lastSegment(players.segments).startTime).toBe(754);
    expect(host.calls).toEqual({ createStream: 1, stopStream: 0 });
    restarted.abort();
    await restarted.run;
  });

  test("an idle slot releases the stream, and the next item opens a new one", async () => {
    const { host, players, play, streamer } = harness();
    const first = await play(MOVIE);
    lastSegment(players.segments).end();
    await first.run;

    streamer.releaseGoLive("idle");
    expect(host.calls).toEqual({ createStream: 1, stopStream: 1 });

    const next = await play(MOVIE);
    expect(host.calls.createStream).toBe(2);
    next.abort();
    await next.run;
  });

  test("stop, leave and voice loss release the stream through leaveVoice", async () => {
    const { host, play, streamer } = harness();
    const first = await play(MOVIE);
    first.abort();
    await first.run;

    await streamer.leaveVoice({ voice: VOICE });
    // Leave is the terminal path for stop, LEAVE and voice loss alike (STREAMER_VOICE_DETACHED).

    expect(host.calls).toEqual({ createStream: 1, stopStream: 1 });
  });

  test("a legacy queue moving from video to music releases the stream", async () => {
    const { host, players, play } = harness();
    const video = await play(MOVIE);
    lastSegment(players.segments).end();
    await video.run;

    const music = await play(SONG);
    expect(lastSegment(players.segments).leased).toBe(false);
    expect(host.calls).toEqual({ createStream: 1, stopStream: 1 });
    music.abort();
    await music.run;
  });

  test("the music slot never ends the video slot's stream on the same account", async () => {
    const { host, play, streamer } = harness();
    const videoSlot = streamer.createPlaybackHandle("video");
    const musicSlot = streamer.createPlaybackHandle("music");
    const video = await play(MOVIE, 0, videoSlot);

    musicSlot.releaseGoLive?.("idle");
    await musicSlot.leaveVoice({ voice: VOICE }, new AbortController().signal);

    expect(host.calls).toEqual({ createStream: 1, stopStream: 0 });
    video.abort();
    await video.run;
  });
});
