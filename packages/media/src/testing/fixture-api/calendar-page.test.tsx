import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, test } from "vitest";
import { CalendarPageSchema } from "#shared/household/calendar.ts";
import { localToday, monthOf } from "#client/calendar/dates.ts";
import { CalendarPage } from "#client/calendar/page.tsx";
import { calendarReadPath, visibleRange } from "#client/calendar/view.ts";
import { routeFixture } from "./router.ts";

const TODAY = localToday();
const THIS_MONTH = monthOf(TODAY);

function fixturePage(
  path: string,
  scenario: "default" | "new-household" = "default",
) {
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

function renderCalendar(
  initialEntry: string,
  seed: (client: QueryClient) => void,
): string {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  seed(client);
  const router = createMemoryRouter(
    [{ path: "*", element: <CalendarPage /> }],
    { initialEntries: [initialEntry] },
  );
  return renderToString(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function makeSyntheticEvent(id: string, title: string, date: string) {
  return {
    id,
    mediaId: `media-${id}`,
    rootMediaId: `media-${id}`,
    artwork: { posterPath: null, backdropPath: null },
    title,
    seriesTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    kind: "digital" as const,
    region: "US" as const,
    date,
    precision: "day" as const,
    availability: "wanted" as const,
    observedAt: null,
  };
}

describe("CalendarPage UI", () => {
  test("renders view tabs with TBA badge, All/Movies/TV filters, owned toggle, and expandable binge drop", () => {
    const range = visibleRange(THIS_MONTH, "agenda");
    const page = fixturePage(
      calendarReadPath({ kind: "all", status: "all" }, range, null),
    );
    const html = renderCalendar("/calendar?view=agenda", (client) => {
      client.setQueryData(["calendar", range.from, range.to, "all", "all"], {
        kind: "data",
        value: {
          events: page.events,
          tbaCount: page.tbaCount ?? 0,
          totalCount: page.totalCount ?? page.events.length,
        },
      });
    });

    // View switcher tabs + TBA badge count.
    expect(html).toContain(">Agenda</a>");
    expect(html).toContain(">Month</a>");
    expect(html).toContain(
      `TBA, ${String(page.tbaCount)} unannounced releases`,
    );

    // Filter bar: All / Movies / TV + Show already in library switch.
    expect(html).toContain('aria-label="Filter by media type"');
    expect(html).toContain(">All</a>");
    expect(html).toContain(">Movies</a>");
    expect(html).toContain(">TV</a>");
    expect(html).toContain('role="switch"');
    expect(html).toContain("Show already in library");

    // Grouped binge drop renders ONE compact row with native <details>/<summary>.
    expect(html).toContain("The Bear");
    expect(html).toContain("Season 5 (Episodes 1–8)");
    expect(html).toContain("Season Drop");
    expect(html).toContain("<details");
    expect(html).toContain("Show 8 episodes</summary>");
    expect(html).toContain("Opening Night");
    expect(html).toContain("Morning Shift");

    // Owned movies hidden by default; no TBA items mixed into dated agenda.
    expect(html).not.toContain("Dune: Part Two");
    expect(html).not.toContain("The Holdovers");
  });

  test("renders dedicated TBA tab with genuinely unreleased upcoming titles", () => {
    const tba = fixturePage("/calendar?view=tba&kind=all");
    const html = renderCalendar("/calendar?view=tba", (client) => {
      client.setQueryData(["calendar", "tba", "all", "all"], {
        kind: "data",
        value: {
          events: tba.events,
          tbaCount: tba.tbaCount ?? tba.events.length,
          totalCount: tba.totalCount ?? tba.events.length,
        },
      });
    });

    expect(html).toContain("To be announced");
    expect(html).toContain("The Holdovers");
    expect(html).toContain("Anatomy of a Fall");
    expect(html).toContain("Theatrical");
    expect(html).toContain("Digital");
    expect(html).toContain("Monitoring");
    expect(html).toContain("Requested");
    expect(html).not.toContain("Show already in library");
  });

  test("renders clear empty state when TBA queue has no matching releases", () => {
    const html = renderCalendar("/calendar?view=tba", (client) => {
      client.setQueryData(["calendar", "tba", "all", "all"], {
        kind: "data",
        value: { events: [], tbaCount: 0, totalCount: 0 },
      });
    });

    expect(html).toContain("No unannounced releases");
    expect(html).toContain('href="/discover"');
  });

  test("distinguishes earlier-in-month past dates from upcoming dates in Agenda", () => {
    const range = visibleRange(THIS_MONTH, "agenda");
    const pastDate = `${THIS_MONTH}-01`;
    const futureDate = `${THIS_MONTH}-28`;
    const events = [
      makeSyntheticEvent("past", "Past Release", pastDate),
      makeSyntheticEvent("future", "Future Release", futureDate),
    ];
    const html = renderCalendar("/calendar?view=agenda", (client) => {
      client.setQueryData(["calendar", range.from, range.to, "all", "all"], {
        kind: "data",
        value: { events, tbaCount: 0, totalCount: events.length },
      });
    });

    if (pastDate < TODAY) {
      expect(html).toContain('data-period="past">Earlier this month</p>');
      expect(html).toContain('data-period="upcoming">Upcoming</p>');
      expect(html).toContain('data-past="true"');
    } else {
      expect(html).not.toContain('data-period="past"');
      expect(html).not.toContain('data-period="upcoming"');
    }
    expect(html).toContain('data-past="false"');

    // An all-future month never prints period dividers and marks every day upcoming.
    const futureMonth = "2099-06";
    const futureRange = visibleRange(futureMonth, "agenda");
    const futureHtml = renderCalendar(
      `/calendar?month=${futureMonth}&view=agenda`,
      (client) => {
        client.setQueryData(
          ["calendar", futureRange.from, futureRange.to, "all", "all"],
          {
            kind: "data",
            value: {
              events: [
                makeSyntheticEvent("f1", "Distant Release", "2099-06-15"),
              ],
              tbaCount: 0,
              totalCount: 1,
            },
          },
        );
      },
    );
    expect(futureHtml).not.toContain('data-period="past"');
    expect(futureHtml).not.toContain('data-period="upcoming"');
    expect(futureHtml).not.toContain('data-past="true"');
    expect(futureHtml).toContain('data-past="false"');

    // An all-past month marks days as past without the current-month divider label.
    const pastMonth = "2020-01";
    const pastRange = visibleRange(pastMonth, "agenda");
    const pastHtml = renderCalendar(
      `/calendar?month=${pastMonth}&view=agenda`,
      (client) => {
        client.setQueryData(
          ["calendar", pastRange.from, pastRange.to, "all", "all"],
          {
            kind: "data",
            value: {
              events: [
                makeSyntheticEvent("p1", "Archive Release", "2020-01-10"),
              ],
              tbaCount: 0,
              totalCount: 1,
            },
          },
        );
      },
    );
    expect(pastHtml).not.toContain('data-period="past"');
    expect(pastHtml).toContain('data-past="true"');
  });
});
