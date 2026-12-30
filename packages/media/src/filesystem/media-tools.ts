import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const RESOLVED_NATIVE_BIN = fileURLToPath(
  new URL("../../generated/native-tools/bin", import.meta.url),
);
const GENERATED_NATIVE_BIN = RESOLVED_NATIVE_BIN.startsWith("/$bunfs/")
  ? "/app/packages/media/generated/native-tools/bin"
  : RESOLVED_NATIVE_BIN;
const MEDIA_TOOL_PATH = [
  GENERATED_NATIVE_BIN,
  ...(process.platform === "win32"
    ? (Bun.env["PATH"] ?? "").split(nodePath.delimiter).filter(Boolean)
    : ["/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin"]),
].join(nodePath.delimiter);

type MediaTool =
  | "ffprobe"
  | "ffmpeg"
  | "7zz"
  | "media-subtitle-analysis"
  | "ffsubsync";
export class MediaToolError extends Error {
  constructor(
    readonly tool: MediaTool,
    readonly reason: "unavailable" | "failed" | "limit" | "cancelled",
  ) {
    super(`${tool}: ${reason}`);
    this.name = "MediaToolError";
  }
}

export type RunMediaTool = (
  tool: MediaTool,
  args: readonly string[],
  options: {
    maxBytes: number;
    timeoutMs: number;
    signal?: AbortSignal;
    checkpoint?: () => Promise<void>;
  },
) => Promise<Uint8Array<ArrayBuffer>>;

/** Bounded, shell-free tool invocation with a credential-free environment. */
export const runMediaTool: RunMediaTool = async (tool, args, options) => {
  options.signal?.throwIfAborted();
  const group =
    (tool === "media-subtitle-analysis" || tool === "ffsubsync") &&
    process.platform !== "win32";
  let child: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    child = Bun.spawn([tool, ...args], {
      detached: group,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: {
        PATH: MEDIA_TOOL_PATH,
        ...(process.platform === "win32"
          ? {
              ...(Bun.env["SystemRoot"] === undefined
                ? {}
                : { SystemRoot: Bun.env["SystemRoot"] }),
              ...(Bun.env["ComSpec"] === undefined
                ? {}
                : { ComSpec: Bun.env["ComSpec"] }),
            }
          : {}),
      },
      windowsHide: true,
    });
  } catch {
    throw new MediaToolError(tool, "unavailable");
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  let failure: MediaToolError | undefined;
  const fail = (reason: "unavailable" | "failed" | "limit" | "cancelled") => {
    failure = new MediaToolError(tool, reason);
    if (group) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (!z.object({ code: z.literal("ESRCH") }).safeParse(error).success)
          throw error;
      }
    } else child.kill("SIGKILL");
  };
  const abort = () => {
    fail("cancelled");
  };
  const timeout = setTimeout(() => {
    fail("limit");
  }, options.timeoutMs);
  let checking = false;
  const beat = async () => {
    if (checking) return;
    checking = true;
    try {
      await options.checkpoint?.();
    } catch {
      fail("cancelled");
    } finally {
      checking = false;
    }
  };
  const heartbeat =
    options.checkpoint === undefined
      ? undefined
      : setInterval(() => {
          void beat();
        }, 10_000);
  options.signal?.addEventListener("abort", abort, { once: true });

  const readStdout = async () => {
    try {
      for await (const chunk of child.stdout) {
        length += chunk.byteLength;
        if (length > options.maxBytes) {
          fail("limit");
          break;
        }
        chunks.push(chunk);
      }
    } catch {
      // Stream closed on kill.
    }
  };

  try {
    const [, code] = await Promise.all([readStdout(), child.exited]);
    if (failure !== undefined) throw failure;
    if (code !== 0 || child.signalCode !== null) {
      throw new MediaToolError(tool, "failed");
    }
    return new Uint8Array(Buffer.concat(chunks));
  } finally {
    clearTimeout(timeout);
    if (heartbeat !== undefined) clearInterval(heartbeat);
    options.signal?.removeEventListener("abort", abort);
  }
};

const StreamSchema = z.object({
  index: z.number().int().nonnegative(),
  codec_type: z.enum(["video", "audio", "subtitle", "attachment", "data"]),
  codec_name: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  color_transfer: z.string().optional(),
  color_primaries: z.string().optional(),
  side_data_list: z
    .array(
      z.object({
        side_data_type: z.string().optional(),
        dv_profile: z.int().nonnegative().optional(),
        bl_present_flag: z.union([z.literal(0), z.literal(1)]).optional(),
        dv_bl_signal_compatibility_id: z.int().nonnegative().max(15).optional(),
      }),
    )
    .max(100)
    .optional(),
  channels: z.number().int().positive().optional(),
  disposition: z
    .object({
      forced: z.union([z.literal(0), z.literal(1)]),
      hearing_impaired: z.union([z.literal(0), z.literal(1)]),
      comment: z.union([z.literal(0), z.literal(1)]).optional(),
      attached_pic: z.union([z.literal(0), z.literal(1)]).optional(),
    })
    .optional(),
  tags: z
    .object({ language: z.string().optional(), title: z.string().optional() })
    .optional(),
});
const ProbeSchema = z.object({
  streams: z.array(StreamSchema),
  format: z.object({
    duration: z.string().regex(/^\d+(?:\.\d+)?$/u),
    size: z.string().regex(/^\d+$/u),
    format_name: z.string(),
  }),
});
export type MediaProbe = z.infer<typeof ProbeSchema>;

export async function inspectMedia(
  path: string,
  options: { run?: RunMediaTool; signal?: AbortSignal } = {},
): Promise<MediaProbe> {
  const run = options.run ?? runMediaTool;
  const bytes = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      path,
    ],
    {
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 60_000,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  const result = ProbeSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  if (
    !result.streams.some((stream) => stream.codec_type === "video") ||
    Number(result.format.duration) <= 0 ||
    Number(result.format.size) <= 0
  )
    throw new MediaToolError("ffprobe", "failed");
  return result;
}

/** Only text subtitle codecs can be extracted into text sidecars; bitmap tracks remain embedded. */
export async function extractEmbeddedSubtitle(
  input: { path: string; streamIndex: number; codec: string },
  options: { run?: RunMediaTool; signal?: AbortSignal } = {},
): Promise<{ format: "srt" | "ass"; bytes: Uint8Array<ArrayBuffer> }> {
  z.number().int().nonnegative().parse(input.streamIndex);
  if (
    !["subrip", "ass", "ssa", "webvtt", "mov_text", "text"].includes(
      input.codec,
    )
  )
    throw new Error("Embedded subtitle requires bitmap handling");
  const format = input.codec === "ass" || input.codec === "ssa" ? "ass" : "srt";
  const run = options.run ?? runMediaTool;
  const bytes = await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      input.path,
      "-map",
      `0:${String(input.streamIndex)}`,
      "-f",
      format,
      "pipe:1",
    ],
    {
      maxBytes: 32 * 1024 * 1024,
      timeoutMs: 60_000,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  return { format, bytes };
}
