export function resolveSystemFfmpeg(): string {
  const configured = process.env["FFMPEG_PATH"];
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  const detected = Bun.which("ffmpeg");
  if (detected === null) {
    throw new Error(
      "Missing required system ffmpeg binary (set FFMPEG_PATH or ensure ffmpeg is on PATH)",
    );
  }
  return detected;
}
