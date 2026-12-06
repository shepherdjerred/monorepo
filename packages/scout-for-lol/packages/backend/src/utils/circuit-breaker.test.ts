import { describe, expect, test, beforeEach, vi } from "vitest";
import * as RealSentry from "@sentry/bun";
import { circuitBreakerStateGauge } from "#src/metrics/index.ts";

// Spy on Sentry.captureException to assert the breaker never pages Bugsink on
// expected third-party upstream outages. Spread the real module so sibling
// test files that rely on other Bugsink exports aren't affected.
const captureException = vi.fn(
  (_error: unknown, _options?: { tags?: Record<string, string> }): void =>
    undefined,
);
await vi.doMock("@sentry/bun", () => ({
  ...RealSentry,
  captureException,
}));

const { CircuitBreaker, OPEN_THRESHOLD } =
  await import("#src/utils/circuit-breaker.ts");

async function gaugeValue(name: string): Promise<number | undefined> {
  const metric = await circuitBreakerStateGauge.get();
  return metric.values.find((entry) => entry.labels.name === name)?.value;
}

describe("CircuitBreaker", () => {
  beforeEach(() => {
    captureException.mockClear();
  });

  test("stays closed below the open threshold without calling Sentry", async () => {
    const cb = new CircuitBreaker("test-below-threshold");
    for (let i = 0; i < OPEN_THRESHOLD - 1; i++) {
      cb.recordFailure(new Error("blip"), { source: "spectator" });
    }
    expect(captureException).not.toHaveBeenCalled();
    expect(cb.getState()).toBe("closed");
    expect(cb.shouldSkip()).toBe(false);
    expect(cb.getConsecutiveFailures()).toBe(OPEN_THRESHOLD - 1);
    expect(await gaugeValue("test-below-threshold")).toBe(0);
  });

  test("opens at OPEN_THRESHOLD and updates Prometheus gauge without paging Sentry", async () => {
    const cb = new CircuitBreaker("test-open");
    for (let i = 0; i < OPEN_THRESHOLD; i++) {
      cb.recordFailure(new Error("outage"), { source: "spectator" });
    }
    expect(cb.getState()).toBe("open");
    expect(cb.shouldSkip()).toBe(true);
    expect(await gaugeValue("test-open")).toBe(1);
    expect(captureException).not.toHaveBeenCalled();
  });

  test("does not report to Sentry even on sustained failures past OPEN_THRESHOLD", () => {
    const cb = new CircuitBreaker("test-sustained");
    for (let i = 0; i < OPEN_THRESHOLD + 5; i++) {
      cb.recordFailure(new Error("outage"), { source: "spectator" });
    }
    expect(cb.getState()).toBe("open");
    expect(captureException).not.toHaveBeenCalled();
  });

  test("recordSuccess resets the failure count and closes the circuit", async () => {
    const cb = new CircuitBreaker("test-reset");
    for (let i = 0; i < OPEN_THRESHOLD; i++) {
      cb.recordFailure(new Error("outage"), { source: "spectator" });
    }
    expect(cb.getState()).toBe("open");
    cb.recordSuccess();
    expect(cb.getState()).toBe("closed");
    expect(cb.getConsecutiveFailures()).toBe(0);
    expect(await gaugeValue("test-reset")).toBe(0);
  });

  test("a flaky service that recovers before the threshold stays closed", () => {
    const cb = new CircuitBreaker("test-flaky");
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < OPEN_THRESHOLD - 1; i++) {
        cb.recordFailure(new Error("blip"), { source: "spectator" });
      }
      cb.recordSuccess();
    }
    expect(captureException).not.toHaveBeenCalled();
    expect(cb.getState()).toBe("closed");
  });
});
