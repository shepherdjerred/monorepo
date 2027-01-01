import { describe, expect, it } from "vitest";
import { localToday, monthOf, shiftMonth } from "#client/calendar/dates.ts";
import { releaseDays } from "#client/calendar/events.ts";
import { calendarReadPath, visibleRange } from "#client/calendar/view.ts";
import { readEveryPage } from "#client/ui/use-cursor-list.ts";
import { CalendarPageSchema } from "#shared/household/calendar.ts";
import { BINGE_DROP_DAY, BUSY_DAY } from "./fixtures/calendar-seeds.ts";
import { AIRING_EPISODES } from "./fixtures/titles.ts";
import { routeFixture } from "./router.ts";
import type { FixtureScenario } from "./scenario.ts";

const THIS_MONTH = monthOf(localToday());

/** One calendar read, as the client makes it. */
function read(path: string, scenario: FixtureScenario = "default") {
  const outcome = routeFixture({
    method: "GET",
    url: new URL(`http://fixture.invalid/api/v1${path}`),
    persona: "member",
    scenario,
  });
  if (outcome.status !== 200) {
    throw new Error(`${path}: HTTP ${String(outcome.status)}`);
  }
  return CalendarPageSchema.parse(outcome.body);
}

function month(
  name: string,
  options?: { limit?: number; includeOwned?: boolean },
) {
  const range = visibleRange(name, "agenda");
  const path = (cursor: string | null) => {
    const whole = calendarReadPath(
      {
        kind: "all",
        status: "all",
        ...(options?.includeOwned === true ? { includeOwned: true } : {}),
      },
      range,
      cursor,
    );
    return options?.limit === undefined
      ? whole
      : whole.replace("limit=100", `limit=${String(options.limit)}`);
  };
  return { range, path };
}

describe("the calendar fixture", () => {
  it("keeps airing episodes off the busy day, whose releases must not depend on today", () => {
    expect(AIRING_EPISODES.filter((airing) => airing.day === BUSY_DAY)).toEqual(
      [],
    );
  });

  it("groups binge drops, hides owned items by default, and separates TBA into view=tba", () => {
    const defaultPage = read(month(THIS_MONTH).path(null));
    const { days, undated } = releaseDays(defaultPage.events);
    const busy = `${THIS_MONTH}-${String(BUSY_DAY).padStart(2, "0")}`;
    const binge = `${THIS_MONTH}-${String(BINGE_DROP_DAY).padStart(2, "0")}`;
    expect(days.get(busy)?.length).toBeGreaterThan(3);
    expect(
      new Set(days.get(busy)?.map((event) => event.kind)).size,
    ).toBeGreaterThan(2);
    // Dated months never mix in date: null TBA items.
    expect(undated).toEqual([]);
    expect(defaultPage.tbaCount).toBeGreaterThan(1);
    expect(
      defaultPage.events.every((event) => event.availability !== "available"),
    ).toBe(true);

    // 8 episodes on BINGE_DROP_DAY collapse into one binge_drop event.
    const bingeEvents = days.get(binge) ?? [];
    const drop = bingeEvents.find((event) => event.kind === "binge_drop");
    expect(drop).toMatchObject({
      seriesTitle: "The Bear",
      seasonNumber: 5,
      episodeCount: 8,
      episodeRange: "E01–E08",
    });
    expect(drop?.groupedEpisodes).toHaveLength(8);

    // Opt-in includeOwned=true reveals owned library releases.
    const withOwned = read(
      month(THIS_MONTH, { includeOwned: true }).path(null),
    );
    expect(
      withOwned.events.some((event) => event.availability === "available"),
    ).toBe(true);
    expect(withOwned.events.length).toBeGreaterThan(defaultPage.events.length);

    // Filtering explicitly by status=available works even with default includeOwned=false.
    const availableOnly = read(
      calendarReadPath(
        { kind: "all", status: "available" },
        visibleRange(THIS_MONTH, "agenda"),
        null,
      ),
    );
    expect(availableOnly.events.length).toBeGreaterThan(0);
    expect(
      availableOnly.events.every((event) => event.availability === "available"),
    ).toBe(true);

    // Dedicated TBA view returns only genuinely unreleased undated items.
    const tbaPage = read("/calendar?view=tba&kind=all");
    expect(tbaPage.events.length).toBe(defaultPage.tbaCount);
    expect(
      tbaPage.events.every(
        (event) => event.date === null && event.precision === "unknown",
      ),
    ).toBe(true);
  });

  it("answers the months either side without leaking undated TBA items", () => {
    for (const offset of [-1, 1, 6]) {
      const name = shiftMonth(THIS_MONTH, offset);
      const { range, path } = month(name);
      const page = read(path(null));
      const { days, undated } = releaseDays(page.events);
      expect(undated).toEqual([]);
      expect(page.tbaCount, name).toBeGreaterThan(1);
      expect(days.size > 0, name).toBe(offset !== 6);
      for (const date of days.keys()) {
        expect(date >= range.from && date <= range.to, date).toBe(true);
      }
    }
  });

  it("pages like the server: following the cursor reads the whole range once", async () => {
    const whole = read(month(THIS_MONTH).path(null));
    expect(whole.nextCursor).toBeNull();
    expect(whole.totalCount).toBe(whole.events.length);
    expect(whole.hasMore).toBe(false);

    const { path } = month(THIS_MONTH, { limit: 7 });
    const first = read(path(null));
    expect(first.events).toHaveLength(7);
    expect(first.nextCursor).not.toBeNull();
    expect(first.hasMore).toBe(true);
    expect(first.totalCount).toBe(whole.events.length);
    let reads = 0;
    const followed = await readEveryPage((cursor) => {
      reads += 1;
      const page = read(path(cursor));
      return Promise.resolve({
        items: page.events,
        nextCursor: page.nextCursor,
      });
    });
    expect(reads).toBe(Math.ceil(whole.events.length / 7));
    expect(followed.items.map((event) => event.id)).toEqual(
      whole.events.map((event) => event.id),
    );
  });

  it("is empty for a household that has asked for nothing", () => {
    expect(read(month(THIS_MONTH).path(null), "new-household")).toEqual({
      events: [],
      nextCursor: null,
      totalCount: 0,
      hasMore: false,
      tbaCount: 0,
    });
  });
});
