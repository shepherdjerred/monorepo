import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createSeekablePlayer,
  GoLiveStreamLease,
  StreamConnection,
  Streamer,
  VoiceConnection,
  type GoLiveTransition,
} from "@shepherdjerred/discord-video-stream";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import { audioProcessingFlags } from "@shepherdjerred/streambot/config/media-features.ts";
import {
  buildGoLivePlayOptions,
  buildVideoPrepareOptions,
} from "@shepherdjerred/streambot/streamer/prepare-options.ts";

// A credential-free measurement of Go Live across segment transitions, using the real ffmpeg,
// native demux, pacer and seekable player, with the network boundary replaced by a recorder.
// Run: bun e2e/go-live-transition-local.ts [before|after]
//
// `before` plays each segment the way every segment used to: its own createStream/stopStream.
// `after` sends every segment through one GoLiveStreamLease. The timeline is the same either way:
// item 1 (16:9) ends naturally, a resolve gap, item 2 (2.39:1, a different picture size) starts,
// then a subtitle change restarts item 2 at its current position.
const mode = process.argv[2] ?? "after";
assert.ok(mode === "before" || mode === "after");
const RESOLVE_GAP_MS = 1500;
const CLIP_SECONDS = 6;
const SUBTITLE_CHANGE_AFTER_MS = 3000;

const directory = await mkdtemp(path.join(tmpdir(), "streambot-golive-"));
const config = loadConfig({
  BOT_TOKEN: "local-probe",
  USER_TOKENS: "local-probe",
  VIDEOS_DIR: directory,
});

function clip(name: string, size: string): string {
  const file = path.join(directory, name);
  const generated = Bun.spawnSync(
    [
      config.ffmpegPath,
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=${size}:rate=30:duration=${String(CLIP_SECONDS)}`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:sample_rate=48000:duration=${String(CLIP_SECONDS)}`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-bf",
      "0",
      "-g",
      "30",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      file,
    ],
    { windowsHide: true },
  );
  assert.equal(generated.exitCode, 0, generated.stderr.toString());
  return file;
}
const wide = clip("wide.mp4", "1920x1080");
const scope = clip("scope.mp4", "1920x804");

// The production types, constructed without logging in; the wire is a recorder.
const client = new DiscordUserGatewayClient();
const streamer = new Streamer(client);
function noNetwork() {
  // Never opens a Discord connection.
}
const voice = new VoiceConnection(
  streamer,
  "local",
  "local",
  "local",
  noNetwork,
);
Object.defineProperty(streamer, "voiceConnection", { get: () => voice });
const conn = voice.webRtcConn;
const counts = {
  createStream: 0,
  stopStream: 0,
  packetizerResets: 0,
  videoAttributes: 0,
};
// RTP clocks as the real packetizers keep them: 90 kHz video, 48 kHz audio, reset by a new packetizer.
const rtp = { video: 0, audio: 0 };
type Frame = { wallMs: number; rtpMs: number; segment: number };
const videoFrames: Frame[] = [];
let segment = 0;
conn.setPacketizer = () => {
  counts.packetizerResets += 1;
  rtp.video = 0;
  rtp.audio = 0;
};
conn.advanceMediaClocks = (elapsedMs: number) => {
  rtp.video += elapsedMs * 90;
  rtp.audio += elapsedMs * 48;
};
conn.sendVideoFrame = (_frame: Buffer, frametime: number) => {
  videoFrames.push({
    wallMs: performance.now(),
    rtpMs: rtp.video / 90,
    segment,
  });
  rtp.video += frametime * 90;
};
conn.sendAudioFrame = (_frame: Buffer, frametime: number) => {
  rtp.audio += frametime * 48;
  return true;
};
voice.setSpeaking = noNetwork;
voice.setVideoAttributes = () => {
  counts.videoAttributes += 1;
};
streamer.createStream = () => {
  counts.createStream += 1;
  voice.streamConnection = new StreamConnection(
    streamer,
    "local",
    "local",
    "local",
    noNetwork,
  );
  return Promise.resolve(conn);
};
streamer.stopStream = () => {
  counts.stopStream += 1;
  voice.streamConnection = undefined;
};
const transitions: GoLiveTransition[] = [];
const lease = new GoLiveStreamLease(streamer, {
  onTransition: (entry) => {
    transitions.push(entry);
  },
});

const audioProcessing = await audioProcessingFlags("local-golive-probe");
const startedAt: number[] = [];
async function play(file: string, startSeconds: number, stopAfterMs?: number) {
  segment += 1;
  const [width, height] = file === scope ? [1920, 804] : [1920, 1080];
  const resolved = {
    title: path.basename(file),
    ffmpegInput: file,
    mediaKind: "video" as const,
    chapters: [],
    // What the resolver's ffprobe reports, so the encoded size follows the source's aspect.
    probedVideo: {
      displayAspect: width / height,
      rotation: 0 as const,
      frameRate: 30,
      interlaced: false,
    },
  };
  const player = createSeekablePlayer(streamer, file, {
    ...(mode === "after" ? { streamLease: lease } : {}),
    prepare: {
      ...buildVideoPrepareOptions({
        stream: config.stream,
        resolved,
        startSeconds,
        volumePercent: 100,
        pipelineMode: "sw",
        audioProcessing,
      }),
      ...(startSeconds > 0 ? { startTime: startSeconds } : {}),
    },
    play: {
      ...buildGoLivePlayOptions(config.stream, resolved),
      streamPreview: false,
    },
  });
  startedAt[segment] = performance.now();
  await player.start();
  if (stopAfterMs === undefined) {
    await player.finished;
    return;
  }
  await Bun.sleep(stopAfterMs);
  player.stop();
}

function firstFrame(of: number): Frame {
  const frame = videoFrames.find((candidate) => candidate.segment === of);
  assert.ok(frame, `segment ${String(of)} sent no video`);
  return frame;
}
function lastFrame(of: number): Frame {
  const frame = videoFrames.findLast((candidate) => candidate.segment === of);
  assert.ok(frame);
  return frame;
}
function transition(from: number, to: number) {
  const before = lastFrame(from);
  const after = firstFrame(to);
  const wallGapMs = after.wallMs - before.wallMs;
  const rtpGapMs = after.rtpMs - before.rtpMs;
  return {
    firstFrameLatencyMs: Math.round(after.wallMs - (startedAt[to] ?? 0)),
    wallGapMs: Math.round(wallGapMs),
    rtpGapMs: Math.round(rtpGapMs),
    // How far the receiver's RTP clock disagrees with wall time across the gap. A reset packetizer
    // shows up as a large negative number: timestamps jumped backwards to a new stream.
    rtpMinusWallMs: Math.round(rtpGapMs - wallGapMs),
  };
}

try {
  await play(wide, 0);
  await Bun.sleep(RESOLVE_GAP_MS);
  await play(scope, 0, SUBTITLE_CHANGE_AFTER_MS);
  await play(scope, SUBTITLE_CHANGE_AFTER_MS / 1000);
  if (mode === "after") lease.release("idle");
  else streamer.stopStream();
  console.log(
    `GO_LIVE_TRANSITION_RESULT ${JSON.stringify({
      mode,
      runtime: Bun.version,
      platform: process.platform,
      encoding: "software (no VAAPI on this host)",
      firstSegmentFirstFrameMs: Math.round(
        firstFrame(1).wallMs - (startedAt[1] ?? 0),
      ),
      nextItem: transition(1, 2),
      subtitleChange: transition(2, 3),
      counts,
      transitions: transitions.map((entry) => entry.kind),
    })}`,
  );
} finally {
  voice.stop();
  streamer.dispose();
  client.destroy();
  await rm(directory, { recursive: true, force: true });
}
