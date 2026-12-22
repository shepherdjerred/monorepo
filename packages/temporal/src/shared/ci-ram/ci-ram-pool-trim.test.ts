import { describe, expect, test } from "vitest";
import {
  evaluateRamPoolTrim,
  RAM_TRIM_DRIFT_THRESHOLD_BYTES,
  RAM_TRIM_FULL_DELTA_BYTES,
  RAM_TRIM_ROUTE_MAX_AGE_MS,
  type RamPoolTrimObservation,
  type RamTrimRecord,
} from "./ci-ram-pool-trim.ts";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const POOL_A = "1234567890123456789";
const POOL_B = "9876543210987654321";
const OBSERVED_AT = "2026-12-09T12:00:00.000Z";
const NOW_SECONDS = Date.parse(OBSERVED_AT) / 1000;
const ALLOC = 6 * GIB;

/** A fresh, ONLINE route with `drift` bytes between resident and allocated. */
function observed(
  drift: number,
  overrides: Partial<RamPoolTrimObservation["route"]> & {
    trim?: RamPoolTrimObservation["trim"];
    observedAt?: string;
  } = {},
): RamPoolTrimObservation {
  const { trim = "idle", observedAt = OBSERVED_AT, ...route } = overrides;
  return {
    observedAt,
    route: {
      state: "ready",
      poolGuid: POOL_A,
      residentBytes: String(ALLOC + drift),
      allocBytes: String(ALLOC),
      publishedAt: String(NOW_SECONDS - 10),
      ...route,
    },
    trim,
  };
}

const settled = (residual: number, poolGuid = POOL_A): RamTrimRecord => ({
  poolGuid,
  requestedAt: "2026-12-09T11:00:00.000Z",
  finishedAt: "2026-12-09T11:05:00.000Z",
  residualDriftBytes: residual,
});

test("the thresholds are 2 GiB (ready), 256 MiB (full), and routes may be up to 5 minutes old", () => {
  expect(RAM_TRIM_DRIFT_THRESHOLD_BYTES).toBe(2 * GIB);
  expect(RAM_TRIM_FULL_DELTA_BYTES).toBe(256 * MIB);
  expect(RAM_TRIM_ROUTE_MAX_AGE_MS).toBe(5 * 60_000);
});

describe("evaluateRamPoolTrim", () => {
  test.each([
    ["a first trim at the threshold", undefined, observed(2 * GIB), true],
    ["no trim one byte under it", undefined, observed(2 * GIB - 1), false],
    [
      "no trim while the residual alone exceeds the threshold",
      settled(3 * GIB),
      observed(3.5 * GIB),
      false,
    ],
    [
      "a trim once drift reaches the residual plus the threshold",
      settled(3 * GIB),
      observed(5 * GIB),
      true,
    ],
    [
      "a record from an earlier pool generation is ignored",
      settled(3 * GIB, POOL_B),
      observed(2 * GIB),
      true,
    ],
    [
      "no trim for a pool that is not ONLINE",
      undefined,
      observed(10 * GIB, { state: "absent" }),
      false,
    ],
    [
      "no trim without a pool GUID",
      undefined,
      observed(10 * GIB, { poolGuid: "" }),
      false,
    ],
    [
      "no trim for a route older than 5 minutes",
      undefined,
      observed(10 * GIB, { publishedAt: String(NOW_SECONDS - 301) }),
      false,
    ],
    [
      "a trim for a route exactly 5 minutes old",
      undefined,
      observed(10 * GIB, { publishedAt: String(NOW_SECONDS - 300) }),
      true,
    ],
    [
      "no trim without publishedAt",
      undefined,
      observed(10 * GIB, { publishedAt: undefined }),
      false,
    ],
    [
      "no trim without an allocated reading, as from an older publisher",
      undefined,
      observed(10 * GIB, { allocBytes: undefined }),
      false,
    ],
    [
      "no trim for a resident reading that is not whole bytes",
      undefined,
      observed(10 * GIB, { residentBytes: "12.5" }),
      false,
    ],
    [
      "no trim while a trim is running",
      undefined,
      observed(10 * GIB, { trim: "running" }),
      false,
    ],
    [
      "no trim while an operator's trim is suspended",
      undefined,
      observed(10 * GIB, { trim: "suspended" }),
      false,
    ],
  ] as const)("%s", (_, previous, observation, trims) => {
    const result = evaluateRamPoolTrim(previous, observation);
    expect(result.trim !== undefined).toBe(trims);
    if (trims)
      expect(result.trim).toEqual({
        poolGuid: POOL_A,
        driftBytes:
          Number(observation.route.residentBytes) -
          Number(observation.route.allocBytes),
      });
  });

  test("a requested trim records its residual from the first route published after it finished", () => {
    const requested: RamTrimRecord = {
      poolGuid: POOL_A,
      requestedAt: "2026-12-09T11:55:00.000Z",
    };
    // Still running: nothing to record yet.
    const running = evaluateRamPoolTrim(
      requested,
      observed(6 * GIB, { trim: "running" }),
    );
    expect(running.record).toEqual(requested);
    expect(running.trim).toBeUndefined();

    // The first tick that sees it stopped dates the finish, but the route it
    // read was published before then and may predate the trim's end.
    const stopped = evaluateRamPoolTrim(requested, observed(6 * GIB));
    expect(stopped.record).toEqual({ ...requested, finishedAt: OBSERVED_AT });
    expect(stopped.trim).toBeUndefined();
    expect(stopped.observation).toContain("awaiting a route published after");

    // The next tick's route postdates the finish: its drift is the residual.
    const later = "2026-12-09T12:05:00.000Z";
    const recorded = evaluateRamPoolTrim(
      stopped.record,
      observed(2.5 * GIB, {
        observedAt: later,
        publishedAt: String(Date.parse(later) / 1000 - 5),
      }),
    );
    expect(recorded.record).toEqual({
      ...requested,
      finishedAt: OBSERVED_AT,
      residualDriftBytes: 2.5 * GIB,
    });
    // 2.5 GiB is over the threshold, but it is what the trim left behind.
    expect(recorded.trim).toBeUndefined();
  });

  test("a route published after the finish records the residual on that same tick", () => {
    const result = evaluateRamPoolTrim(
      {
        poolGuid: POOL_A,
        requestedAt: "2026-12-09T11:55:00.000Z",
        finishedAt: "2026-12-09T11:59:00.000Z",
      },
      observed(GIB),
    );
    expect(result.record?.residualDriftBytes).toBe(GIB);
  });

  test("a drift below the residual lowers it, as the stranded extents are reused", () => {
    const lower = evaluateRamPoolTrim(settled(3 * GIB), observed(GIB));
    expect(lower.record?.residualDriftBytes).toBe(GIB);
    // The next trim now waits for 1 + 2 GiB, not 3 + 2 GiB.
    expect(evaluateRamPoolTrim(lower.record, observed(3 * GIB)).trim).toEqual({
      poolGuid: POOL_A,
      driftBytes: 3 * GIB,
    });
    // A negative drift (allocated above resident) floors the residual at 0.
    expect(
      evaluateRamPoolTrim(settled(3 * GIB), observed(-GIB)).record
        ?.residualDriftBytes,
    ).toBe(0);
  });

  test("a new pool GUID discards the record; a pool that is not ONLINE keeps it", () => {
    expect(
      evaluateRamPoolTrim(settled(3 * GIB, POOL_B), observed(GIB)).record,
    ).toBeNull();
    const absent = evaluateRamPoolTrim(
      settled(3 * GIB),
      observed(GIB, { state: "absent", poolGuid: "-" }),
    );
    expect(absent.record).toEqual(settled(3 * GIB));
    expect(absent.observation).toBe(
      "RAM pool is not ONLINE (route state absent); no trim",
    );
  });

  test("trimOnFull trims on 256 MiB above residual while route state is full, without spinning on unchanged residual", () => {
    const fullWithDelta = observed(3 * GIB + 256 * MIB, { state: "full" });
    // Legacy behavior (trimOnFull omitted) keeps waiting for +2 GiB.
    expect(
      evaluateRamPoolTrim(settled(3 * GIB), fullWithDelta).trim,
    ).toBeUndefined();
    // With trimOnFull, state=full trims at residual + 256 MiB.
    expect(
      evaluateRamPoolTrim(settled(3 * GIB), fullWithDelta, { trimOnFull: true })
        .trim,
    ).toEqual({
      poolGuid: POOL_A,
      driftBytes: 3 * GIB + 256 * MIB,
    });
    // One byte under residual + 256 MiB does not spin-trim while full.
    expect(
      evaluateRamPoolTrim(
        settled(3 * GIB),
        observed(3 * GIB + 256 * MIB - 1, { state: "full" }),
        { trimOnFull: true },
      ).trim,
    ).toBeUndefined();
    // When route is ready, trimOnFull keeps the 2 GiB threshold.
    expect(
      evaluateRamPoolTrim(
        settled(3 * GIB),
        observed(3 * GIB + 512 * MIB, { state: "ready" }),
        { trimOnFull: true },
      ).trim,
    ).toBeUndefined();
  });
});
