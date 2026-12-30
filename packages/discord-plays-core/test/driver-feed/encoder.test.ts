import { describe, expect, it } from "vitest";
import {
  DriverFeedEncoder,
  H264_CODEC_STRING,
  buildDriverFeedArgs,
  driverFeedOutputSize,
  type DriverFeedEncoderOptions,
  type DriverFeedProcessFactory,
  type DriverFeedSourceFormat,
} from "#src/driver-feed/encoder.ts";
import type { DriverFeedProcess } from "#src/driver-feed/process-stdin.ts";
import { silentLogger } from "#src/logger.ts";

/** Mario Kart's SpaghettiKart output: 640x480 BGRA at 30 fps. */
function mk64Source(fps: number): DriverFeedSourceFormat {
  return { width: 640, height: 480, fps, pixelFormat: "bgra" };
}

const BASE: DriverFeedEncoderOptions = {
  source: mk64Source(30),
  output: driverFeedOutputSize(480, 4 / 3),
  bitrateKbps: 2500,
  bitrateMaxKbps: 4000,
  keyframeIntervalFrames: 30,
  hardwareAcceleration: false,
  vaapiDevice: "/dev/dri/renderD128",
  encoderAsyncDepth: 1,
};

/** Value following `flag`, so assertions do not depend on argument order. */
function valueOf(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
}

describe("driverFeedOutputSize", () => {
  it("sizes the 4:3 picture in square pixels", () => {
    expect(driverFeedOutputSize(480, 4 / 3)).toEqual({
      width: 640,
      height: 480,
    });
    expect(driverFeedOutputSize(720, 4 / 3)).toEqual({
      width: 960,
      height: 720,
    });
  });

  it("sizes the GBA's 3:2 picture in square pixels", () => {
    expect(driverFeedOutputSize(480, 3 / 2)).toEqual({
      width: 720,
      height: 480,
    });
  });

  it("keeps both dimensions even, as 4:2:0 chroma requires", () => {
    for (const height of [121, 241, 357, 483]) {
      const size = driverFeedOutputSize(height, 4 / 3);
      expect(size.width % 2).toBe(0);
      expect(size.height % 2).toBe(0);
    }
  });
});

describe("buildDriverFeedArgs", () => {
  it("describes the game's raw BGRA output on stdin", () => {
    const args = buildDriverFeedArgs(BASE);
    expect(valueOf(args, "-f")).toBe("rawvideo");
    expect(valueOf(args, "-pix_fmt")).toBe("bgra");
    expect(valueOf(args, "-video_size")).toBe("640x480");
    expect(valueOf(args, "-framerate")).toBe("30");
    expect(valueOf(args, "-i")).toBe("pipe:0");
  });

  it("encodes every frame at 60 fps output", () => {
    const args = buildDriverFeedArgs({ ...BASE, source: mk64Source(60) });
    expect(valueOf(args, "-video_size")).toBe("640x480");
    expect(valueOf(args, "-framerate")).toBe("60");
    // Every frame is encoded: the output rate matches the input.
    expect(valueOf(args, "-r")).toBe("60");
    expect(valueOf(args, "-vf")).toBe("scale=640:480,format=yuv420p");
  });

  it("emits size-framed FLV on stdout so frames ship without waiting", () => {
    const args = buildDriverFeedArgs(BASE);
    // Output muxer is the last `-f`; the leading one selects the rawvideo input.
    // A raw H.264 stream here would hold every frame until the next arrived.
    expect(args.slice(-5)).toEqual([
      "-f",
      "flv",
      "-flvflags",
      "no_duration_filesize+no_metadata",
      "pipe:1",
    ]);
    expect(args).not.toContain("-bsf:v");
  });

  it("pins the profile and level that H264_CODEC_STRING advertises", () => {
    const args = buildDriverFeedArgs(BASE);
    expect(valueOf(args, "-profile:v")).toBe("main");
    // "40", not "4.0": h264_vaapi rejects the dotted spelling.
    expect(valueOf(args, "-level")).toBe("40");
    expect(H264_CODEC_STRING).toBe("avc1.4D4028");
  });

  it("disables B-frames so access units leave in presentation order", () => {
    expect(valueOf(buildDriverFeedArgs(BASE), "-bf")).toBe("0");
  });

  it("pairs -g with -keyint_min so the keyframe cadence is exact", () => {
    const args = buildDriverFeedArgs({ ...BASE, keyframeIntervalFrames: 15 });
    expect(valueOf(args, "-g")).toBe("15");
    expect(valueOf(args, "-keyint_min")).toBe("15");
  });

  it("keeps the rate-control buffer near one frame to bound encoder latency", () => {
    const args = buildDriverFeedArgs(BASE);
    // 2500 kbps / 30 fps ~= 83 kbit per frame; two frames of slack.
    expect(valueOf(args, "-bufsize")).toBe("166k");
    expect(valueOf(args, "-b:v")).toBe("2500k");
    expect(valueOf(args, "-maxrate")).toBe("4000k");
  });

  it("uses libx264 with a forced-IDR keyframe cadence when there is no GPU", () => {
    const args = buildDriverFeedArgs(BASE);
    expect(valueOf(args, "-c:v")).toBe("libx264");
    expect(valueOf(args, "-tune")).toBe("zerolatency");
    // Without this, -g yields recovery points rather than true entry points.
    expect(valueOf(args, "-forced-idr")).toBe("1");
    expect(valueOf(args, "-vf")).toBe("scale=640:480,format=yuv420p");
    expect(args).not.toContain("-init_hw_device");
  });

  it("uploads to VAAPI and honours the async-depth latency knob when accelerated", () => {
    const args = buildDriverFeedArgs({
      ...BASE,
      hardwareAcceleration: true,
      encoderAsyncDepth: 1,
    });
    expect(valueOf(args, "-c:v")).toBe("h264_vaapi");
    expect(valueOf(args, "-init_hw_device")).toBe(
      "vaapi=va:/dev/dri/renderD128",
    );
    expect(valueOf(args, "-filter_hw_device")).toBe("va");
    expect(valueOf(args, "-vf")).toBe(
      "scale=640:480,format=nv12|vaapi,hwupload",
    );
    // VBR, else h264_vaapi ignores the bitrate ceiling entirely.
    expect(valueOf(args, "-rc_mode")).toBe("VBR");
    expect(valueOf(args, "-async_depth")).toBe("1");
  });

  it("carries no audio input — audio is sent as PCM beside the video", () => {
    expect(buildDriverFeedArgs(BASE)).toContain("-an");
  });

  it("describes a GBA's RGBA framebuffer and keeps pixel art crisp", () => {
    const args = buildDriverFeedArgs({
      ...BASE,
      source: { width: 240, height: 160, fps: 59.7275, pixelFormat: "rgba" },
      output: driverFeedOutputSize(480, 3 / 2),
      scaleFlags: "neighbor",
    });
    expect(valueOf(args, "-pix_fmt")).toBe("rgba");
    expect(valueOf(args, "-video_size")).toBe("240x160");
    expect(valueOf(args, "-framerate")).toBe("59.7275");
    expect(valueOf(args, "-vf")).toBe(
      "scale=720:480:flags=neighbor,format=yuv420p",
    );
  });
});

describe("DriverFeedEncoder lifecycle", () => {
  it("ignores stdout queued by a process after stop invalidates its session", async () => {
    const script = String.raw`
      process.on("SIGTERM", () => {
        process.stdout.write(Buffer.from([
          0, 0, 0, 1, 9, 240,
          0, 0, 0, 1, 101, 1,
          0, 0, 0, 1, 9, 240,
        ]));
        setTimeout(() => process.exit(0), 10);
      });
      process.stderr.write("ready\n");
      setInterval(() => {}, 1000);
    `;
    let spawned: DriverFeedProcess | undefined;
    const processFactory: DriverFeedProcessFactory = () => {
      const child = Bun.spawn([process.execPath, "-e", script], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      spawned = child;
      return child;
    };
    const ready = Promise.withResolvers<boolean>();
    const logger = {
      ...silentLogger,
      error: (message: unknown, ...meta: unknown[]) => {
        const data = meta[0];
        if (
          message === "driver feed ffmpeg" &&
          typeof data === "object" &&
          data !== null &&
          "stderr" in data &&
          data.stderr === "ready"
        ) {
          ready.resolve(true);
        }
      },
    };
    const units: Buffer[] = [];
    const encoder = new DriverFeedEncoder(
      BASE,
      logger,
      {
        onAccessUnit: (unit) => {
          units.push(unit.bytes);
        },
      },
      processFactory,
    );

    encoder.start();
    const child = spawned;
    if (child === undefined) throw new Error("test process was not spawned");
    await ready.promise;
    encoder.stop();
    await child.exited;

    expect(units).toHaveLength(0);
    expect(encoder.running).toBe(false);
  });
});
