import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { ExploreQuota } from "#src/components/explore/explore-quota.tsx";

const NOW = new Date(2027, 0, 5, 12, 0);
const at = (day: number, hour: number) =>
  new Date(2027, 0, day, hour).toISOString();
const quota = (window: string, remaining: number, resetsAt: string) => ({
  window,
  remaining,
  limit: 40,
  resetsAt,
});

function markup(props: React.ComponentProps<typeof ExploreQuota>): string {
  vi.useFakeTimers({ now: NOW });
  try {
    return renderToStaticMarkup(<ExploreQuota {...props} />);
  } finally {
    vi.useRealTimers();
  }
}

describe("ExploreQuota", () => {
  test("counts down the tightest window", () => {
    const html = markup({
      quota: [quota("hour", 12, at(5, 13)), quota("day", 9, at(6, 0))],
    });
    expect(html).toContain("9 of 40 questions left this day");
  });

  test("waits for the last used-up window, not the first", () => {
    const html = markup({
      quota: [quota("hour", 0, at(5, 13)), quota("week", 0, at(8, 9))],
    });
    expect(html).toContain("No questions left · Resets Jan 8 at 9:00 AM");
  });

  test("names only the time when it is today", () => {
    expect(markup({ quota: [quota("hour", 0, at(5, 13))] })).toContain(
      "Resets at 1:00 PM",
    );
  });

  test("counts a used-up monthly allowance", () => {
    const html = markup({
      quota: [quota("day", 30, at(6, 0))],
      spending: {
        userRemainingMicros: 0,
        globalRemainingMicros: 500,
        resetsAt: at(31, 0),
      },
    });
    expect(html).toContain("No questions left · Resets Jan 31");
  });

  test("lets go of a window whose reset has passed", () => {
    expect(markup({ quota: [quota("hour", 0, at(5, 11))] })).toBe("");
  });
});
