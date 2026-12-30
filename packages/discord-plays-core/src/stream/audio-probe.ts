/** ffprobe a NUT file and return its opus audio stream packet count (0 if none). */
export function probeOpusPacketCount(nutPath: string): number {
  const probe = Bun.spawnSync(
    [
      "ffprobe",
      "-v",
      "error",
      "-select_streams",
      "a",
      "-show_entries",
      "stream=codec_name,nb_read_packets",
      "-count_packets",
      "-of",
      "csv=p=0",
      nutPath,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const line = probe.stdout.toString("utf8").trim();
  if (!line.includes("opus")) return 0;
  const count = Number(line.split(",").at(-1));
  return Number.isFinite(count) ? count : 0;
}

/** Decode a NUT file's first audio track to raw s16le PCM. */
export function decodeNutAudioPcm(
  nutPath: string,
  options: { channels: number; sampleRate: number; maxBuffer?: number },
): Buffer {
  const dec = Bun.spawnSync(
    [
      "ffmpeg",
      "-v",
      "error",
      "-i",
      nutPath,
      "-map",
      "0:a:0",
      "-f",
      "s16le",
      "-ac",
      String(options.channels),
      "-ar",
      String(options.sampleRate),
      "-",
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return Buffer.from(dec.stdout);
}
