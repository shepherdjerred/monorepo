import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { DailyPlayersChart, DailyPlaytimeChart } from "./charts-line.tsx";
import { ActivityCalendarHeatmap } from "./charts-matrix.tsx";

const points = [
  {
    day: "2026-03-08",
    activeHours: 1,
    connectedHours: 2,
    uniquePlayers: 3,
    newPlayers: 1,
    returningPlayers: 2,
    sessions: 5,
  },
];

function dayLinks(html: string) {
  return Array.from(
    html.matchAll(/href="(\/explore\?[^"]+)"/gu),
    (match) => match[1],
  );
}

test("the chart and its table explore the same day and metric", () => {
  for (const [Chart, metric] of [
    [DailyPlayersChart, "players"],
    [DailyPlaytimeChart, "activeHours"],
  ] as const) {
    const html = renderToStaticMarkup(
      <Chart points={points} caption="Activity" />,
    );
    const link = `/explore?from=2026-03-08&amp;to=2026-03-08&amp;metric=${metric}`;
    expect(dayLinks(html)).toEqual([link, link]);
  }
});

test("only the server calendar links to server-wide activity", () => {
  const personal = renderToStaticMarkup(
    <ActivityCalendarHeatmap days={points} caption="Visits" />,
  );
  const server = renderToStaticMarkup(
    <ActivityCalendarHeatmap days={points} caption="Visits" exploreDays />,
  );
  const link = "/explore?from=2026-03-08&amp;to=2026-03-08&amp;metric=players";
  expect(dayLinks(personal)).toEqual([]);
  expect(dayLinks(server)).toEqual([link, link]);
});
