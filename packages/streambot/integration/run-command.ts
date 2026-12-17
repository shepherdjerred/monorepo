import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";

export const NEVER_ABORT: AbortSignal = new AbortController().signal;

/** Build a local integration test config honoring FFMPEG_PATH / FFPROBE_PATH overrides. */
export function loadIntegrationConfig(): ReturnType<typeof loadConfig> {
  const ffmpegPath = Bun.env["FFMPEG_PATH"];
  const ffprobePath = Bun.env["FFPROBE_PATH"];
  return loadConfig({
    BOT_TOKEN: "bot-token",
    USER_TOKENS: "user-token",
    VIDEOS_DIR: "/tmp/videos",
    ...(ffmpegPath === undefined || ffmpegPath === ""
      ? {}
      : { FFMPEG_PATH: ffmpegPath }),
    ...(ffprobePath === undefined || ffprobePath === ""
      ? {}
      : { FFPROBE_PATH: ffprobePath }),
  });
}

/**
 * Run a command to completion, failing loudly with its stderr.
 *
 * Shared by the integration suites because both drive real ffmpeg/ffprobe and both need the same
 * thing from a failure: the exit code and enough stderr to say what ffmpeg objected to. A silent
 * non-zero exit here would surface later as a confusing assertion on a fixture that was never
 * built, which is the hardest kind of integration failure to read.
 */
export async function runCommand(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
  });
  const [stderr, code] = await Promise.all([
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `command failed (${String(code)}): ${cmd.join(" ")}\n${stderr.trim().slice(-800)}`,
    );
  }
}
