/** Pace native video from the 48 kHz stereo PCM clock, including slow renders.
 * The latest frame can fill several output slots when capture stalls.
 */
export class NativeMediaClock {
  private frame: { bytes: Buffer; timeMs: number } | undefined;
  private samples = 0;
  private nextVideoSample = 0;
  private frameEmitted = false;

  constructor(
    private readonly output: {
      frame: (bytes: Buffer, timeMs: number, repeated: boolean) => void;
      audio: (bytes: Buffer, timeMs: number) => void;
    },
  ) {}

  video(bytes: Buffer, timeMs: number): boolean {
    const superseded = this.frame !== undefined && !this.frameEmitted;
    this.frame = { bytes, timeMs };
    this.frameEmitted = false;
    return superseded;
  }

  audio(bytes: Buffer, timeMs: number): void {
    const frame = this.frame;
    if (frame === undefined) return;
    if (bytes.length % 4 !== 0) throw new Error("Partial stereo PCM sample");
    this.samples += bytes.length / 4;
    while (this.nextVideoSample < this.samples) {
      this.output.frame(frame.bytes, frame.timeMs, this.frameEmitted);
      this.frameEmitted = true;
      this.nextVideoSample += 1600;
    }
    this.output.audio(bytes, timeMs);
  }
}
