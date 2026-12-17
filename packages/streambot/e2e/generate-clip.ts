export async function generateTestClip(options: {
  ffmpegPath: string;
  outputPath: string;
  durationSeconds: number;
  label: string;
}): Promise<void> {
  const { ffmpegPath, outputPath, durationSeconds, label } = options;
  const duration = String(durationSeconds);
  const proc = Bun.spawn(
    [
      ffmpegPath,
      "-y",
      "-f",
      "lavfi",
      "-i",
      `testsrc=duration=${duration}:size=1280x720:rate=30`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:duration=${duration}`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      outputPath,
    ],
    { stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true },
  );
  const [stderr, code] = await Promise.all([
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `ffmpeg ${label} generation failed (code ${String(code)}): ${stderr.trim()}`,
    );
  }
}
