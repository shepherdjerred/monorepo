import { describe, expect, it } from "vitest";
import { turboCacheCleanActivityOptions } from "./maintenance.ts";

describe("Turbo cache cleanup activity options", () => {
  it("bounds the HTTP scan with start-to-close, heartbeat, and retry limits", () => {
    expect(turboCacheCleanActivityOptions.startToCloseTimeout).toBe(
      "5 minutes",
    );
    expect(turboCacheCleanActivityOptions.heartbeatTimeout).toBe("2 minutes");
    expect(turboCacheCleanActivityOptions.retry.maximumAttempts).toBe(3);
  });
});
