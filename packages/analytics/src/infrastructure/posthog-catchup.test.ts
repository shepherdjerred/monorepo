import { describe, expect, test, vi } from "vitest";
import {
  planPosthogCatchup,
  type CatchupRow,
  type CatchupSource,
  type CatchupTarget,
} from "./posthog-catchup.ts";
import type { NormalizedEvent } from "#domain/normalize.ts";

const range = { start: "2026-12-06T00:00:00Z", end: "2026-12-07T00:00:00Z" };
function event(
  n: number,
  changes: Partial<NormalizedEvent> = {},
): NormalizedEvent {
  return {
    id: `id-${String(n)}`,
    occurredAt: new Date("2026-12-06T13:30:10.123Z"),
    insertId: `insert-${String(n)}`,
    siteKey: "site",
    stage: "prod",
    source: "import",
    event: "$pageview",
    distinctId: `person-${String(n)}`,
    sessionId: null,
    host: null,
    pathname: null,
    referrerDomain: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    guildId: null,
    countryCode: null,
    city: null,
    browser: null,
    os: null,
    deviceType: null,
    lcpMs: null,
    inpMs: null,
    cls: null,
    fcpMs: null,
    dwellMs: null,
    maxScrollPct: null,
    properties: { nested: { b: 2, a: 1 } },
    ...changes,
  };
}
function row(n: number, timestamp = "2026-12-06T13:30:10.123456Z"): CatchupRow {
  return {
    uuid: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
    timestamp,
    occurredTimestamp: timestamp,
    event: event(n),
  };
}
function source(pages: readonly (readonly CatchupRow[])[]): CatchupSource {
  let i = 0;
  return {
    snapshotId: "fixture-snapshot",
    page: vi.fn((_range, _cursor) => Promise.resolve(pages[i++] ?? [])),
  };
}
function target(candidates: readonly NormalizedEvent[] = []): CatchupTarget {
  return {
    candidates: vi.fn((events) =>
      Promise.resolve(events.map(() => candidates)),
    ),
  };
}
describe("bounded event-only PostHog catch-up planning", () => {
  test("reaches all 2001 equal-timestamp rows with full-precision cursor and performs no writes", async () => {
    const rows = Array.from({ length: 2001 }, (_, n) => row(n));
    const src = source([rows.slice(0, 2000), rows.slice(2000), []]);
    const dst = target();
    const plan = await planPosthogCatchup({ range, source: src, target: dst });
    expect(plan.decisions).toHaveLength(2001);
    expect(src.page).toHaveBeenNthCalledWith(2, range, {
      timestamp: "2026-12-06T13:30:10.123456Z",
      uuid: rows[1999]?.uuid,
    });
    expect(dst.candidates).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(dst.candidates).mock.calls.map(([events]) => events.length),
    ).toEqual([2000, 1]);
    expect(plan.decisions.map((decision) => decision.uuid)).toEqual(
      rows.map((item) => item.uuid),
    );
  });
  test("treats same-key differences in extracted route as conflicts", async () => {
    const dst = target([event(1, { pathname: "/other" })]);
    const plan = await planPosthogCatchup({
      range,
      source: source([[row(1)], []]),
      target: dst,
    });
    expect(plan.decisions[0]?.status).toBe("conflict");
  });
  test("accepts equal normalized milliseconds with distinct source microseconds in order", async () => {
    const a = row(0, "2026-12-06T13:30:10.123001Z");
    const b = row(1, "2026-12-06T13:30:10.123999Z");
    const plan = await planPosthogCatchup({
      range,
      source: source([[a], [b], []]),
      target: target(),
    });
    expect(plan.decisions).toHaveLength(2);
  });
});
describe("catch-up source and conflict validation", () => {
  test("keeps a late-arriving event whose occurred time is before the receipt interval", async () => {
    const late = {
      ...row(3),
      occurredTimestamp: "2026-11-01T01:02:03.123456Z",
      event: event(3, { occurredAt: new Date("2026-11-01T01:02:03.123Z") }),
    };
    const plan = await planPosthogCatchup({
      range,
      source: source([[late], []]),
      target: target(),
    });
    expect(plan.decisions[0]?.event.occurredAt.toISOString()).toBe(
      "2026-11-01T01:02:03.123Z",
    );
  });
  test("accepts the inclusive start boundary with a matching normalized timestamp", async () => {
    const atStart = {
      ...row(0, range.start),
      event: event(0, { occurredAt: new Date(range.start) }),
    };
    const plan = await planPosthogCatchup({
      range,
      source: source([[atStart], []]),
      target: target(),
    });
    expect(plan.decisions[0]?.status).toBe("missing");
  });
  test("rejects end-boundary, malformed timestamp, repeated cursor and invalid ranges", async () => {
    for (const invalid of [
      row(0, range.end),
      row(0, "2026-02-30T13:30:10Z"),
      row(0, "2026-12-06T13:30:10+00:00"),
    ]) {
      await expect(
        planPosthogCatchup({
          range,
          source: source([[invalid]]),
          target: target(),
        }),
      ).rejects.toThrow();
    }
    await expect(
      planPosthogCatchup({
        range,
        source: source([[row(0)], [row(0)]]),
        target: target(),
      }),
    ).rejects.toThrow("cursor");
    await expect(
      planPosthogCatchup({
        range: { start: range.end, end: range.start },
        source: source([]),
        target: target(),
      }),
    ).rejects.toThrow("range");
  });
  test("classifies exact normalized event and rejects same-key mismatch", async () => {
    const exact = event(1, {
      id: "different-target-id",
      source: "web",
      properties: { nested: { a: 1, b: 2 } },
    });
    const success = await planPosthogCatchup({
      range,
      source: source([[row(1)], []]),
      target: target([exact]),
    });
    expect(success.decisions[0]?.status).toBe("exact");
    const dst = target([event(1, { event: "different" })]);
    const conflict = await planPosthogCatchup({
      range,
      source: source([[row(1)], []]),
      target: dst,
    });
    expect(conflict.decisions[0]?.status).toBe("conflict");
  });
  test("holds alternate insert IDs and preserves identity by passing only decisions", async () => {
    const dst = target([event(1, { insertId: "alternate" })]);
    const plan = await planPosthogCatchup({
      range,
      source: source([[row(1)], []]),
      target: dst,
    });
    expect(plan.decisions[0]?.status).toBe("ambiguous");
  });
  test("rejects missing insert IDs and colliding normalized keys before apply", async () => {
    await expect(
      planPosthogCatchup({
        range,
        source: source([[{ ...row(1), event: event(1, { insertId: null }) }]]),
        target: target(),
      }),
    ).rejects.toThrow("insert id");
    const second = { ...row(2), event: event(1) };
    await expect(
      planPosthogCatchup({
        range,
        source: source([[row(1), second]]),
        target: target(),
      }),
    ).rejects.toThrow("duplicate source event key");
    const alternate = { ...row(2), event: event(1, { insertId: "other" }) };
    await expect(
      planPosthogCatchup({
        range,
        source: source([[row(1), alternate]]),
        target: target(),
      }),
    ).rejects.toThrow("ambiguous source event signature");
  });
});
