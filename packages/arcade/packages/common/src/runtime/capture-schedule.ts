/** Select at most one render per output slot without moving the schedule with
 * callback jitter. A render slightly ahead of the deadline can fill that slot.
 */
export class CaptureSchedule {
  private nextDeadlineMs: number | undefined;
  private readonly periodMs: number;

  constructor(fps: number) {
    this.periodMs = 1000 / fps;
  }

  take(nowMs: number): boolean {
    if (this.nextDeadlineMs === undefined) {
      this.nextDeadlineMs = nowMs + this.periodMs;
      return true;
    }
    const elapsed = nowMs + this.periodMs / 4 - this.nextDeadlineMs;
    if (elapsed < 0) return false;
    this.nextDeadlineMs +=
      (Math.floor(elapsed / this.periodMs) + 1) * this.periodMs;
    return true;
  }
}
