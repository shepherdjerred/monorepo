import { setImmediate } from "node:timers/promises";

/** A page the scanner cannot finish is refused, never passed unread. */
export class ScanLimitError extends Error {
  override name = "ScanLimitError";
}

/**
 * The most text one scan reads. PinchTab has no limit. The largest page
 * promotion accepts has 3,000 nodes, which is far below this.
 */
const MAX_SCAN_CHARACTERS = 512 * 1024;
const MAX_SCAN_MS = 10_000;
const YIELD_EVERY_MS = 25;

/** Keeps one scan bounded, and lets other requests run while it works. */
export class ScanBudget {
  private readonly deadline: number;
  private lastYield = performance.now();

  constructor(text: string, maxMs = MAX_SCAN_MS) {
    if (text.length > MAX_SCAN_CHARACTERS) {
      throw new ScanLimitError("the page has too much text to scan");
    }
    this.deadline = performance.now() + maxMs;
  }

  async checkpoint(): Promise<void> {
    const now = performance.now();
    if (now > this.deadline) {
      throw new ScanLimitError("the page took too long to scan");
    }
    if (now - this.lastYield < YIELD_EVERY_MS) return;
    await setImmediate();
    this.lastYield = performance.now();
  }
}
