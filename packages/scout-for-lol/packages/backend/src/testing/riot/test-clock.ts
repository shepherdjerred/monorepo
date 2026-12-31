import { vi } from "vitest";

/**
 * Hold `Date` at one moment; timers and the database keep real time. No LP
 * change is known across a ranked reset, so a test that records ranks around
 * the real date would fail on a reset day.
 */
export function holdTestClock(now: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now });
}
