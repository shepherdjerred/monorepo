import { DiscordOpusEncoder } from "@shepherdjerred/voice-assistant";

export async function rawFileToDiscordOpusPackets(
  file: string,
  ffmpegPath: string,
  errorPrefix = `Audio conversion failed for ${file}`,
): Promise<Uint8Array[]> {
  const child = Bun.spawn(
    [
      ffmpegPath,
      "-v",
      "error",
      "-i",
      file,
      "-af",
      "apad=pad_dur=2",
      "-f",
      "s16le",
      "-ac",
      "1",
      "-ar",
      "24000",
      "pipe:1",
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [pcmBuffer, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`${errorPrefix}: ${stderr.trim()}`);
  }
  const pcm = new Uint8Array(pcmBuffer);
  const encoder = new DiscordOpusEncoder();
  try {
    return [...encoder.encode(pcm), ...encoder.finish()];
  } finally {
    encoder.close();
    pcm.fill(0);
  }
}
