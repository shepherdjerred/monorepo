/**
 * Legacy PinchTab lease wrapper delegating to `createScreenshotLease`.
 */
import {
  createScreenshotLease,
  type ScreenshotLeaseHandle,
} from "./browser-lease.ts";

export function createPinchtabLease(
  target: string,
  timeoutMs = 60_000,
): Promise<ScreenshotLeaseHandle<"pinchtab">> {
  return createScreenshotLease("pinchtab", target, timeoutMs);
}
