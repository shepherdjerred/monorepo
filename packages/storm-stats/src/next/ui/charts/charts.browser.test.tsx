import type { ReactNode } from "react";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { ColumnChart } from "./column-chart.tsx";
import { FlowChart } from "./flow-chart.tsx";
import { CalendarHeatmap, WeekHourHeatmap } from "./heatmap.tsx";
import { LineChart } from "./line-chart.tsx";

// Every value here is made up.
const day = (index: number) =>
  new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10);
const wave = (length: number, size: number, shift: number) =>
  Array.from({ length }, (_, index) => ({
    day: day(index),
    value: Math.round(size * (1.2 + Math.sin((index + shift) / 4))),
  }));

const CATEGORIES = [
  "Sample quests",
  "Sample votes",
  "Sample trades",
  "Sample events",
  "Sample arena",
  "Everything else with a very long sample name that has to wrap",
];

function Charts() {
  return (
    <>
      <Panel title="Lines">
        <LineChart
          label="Sample visitors per day"
          series={[
            {
              name: "First sample",
              points: wave(60, 20, 0).filter((_, i) => i < 20 || i > 27),
            },
            { name: "Second sample", points: wave(60, 8, 9) },
          ]}
        />
      </Panel>
      <Panel title="Columns">
        <ColumnChart
          label="Sample crystals earned per week"
          every="week"
          series={CATEGORIES.map((name, category) => ({
            name,
            points: Array.from({ length: 12 }, (_, week) => ({
              day: day(week * 7),
              value: (category + 1) * 90_000 + ((week * 7) % 5) * 60_000,
            })),
          }))}
        />
      </Panel>
      <Panel title="Flow">
        <FlowChart
          label="Sample crystals in and out"
          totalName="Players"
          sources={[
            { name: "Sample quests", value: 4_200_000 },
            { name: "Sample votes", value: 1_100_000 },
            { name: "A source with a very long sample name", value: 9000 },
          ]}
          sinks={[
            { name: "Sample shops", value: 2_000_000 },
            { name: "Sample travel", value: 300_000 },
            { name: "Sample plots", value: 1 },
          ]}
        />
      </Panel>
      <Panel title="Week">
        <WeekHourHeatmap
          label="Sample activity by weekday and hour"
          cells={Array.from({ length: 160 }, (_, index) => ({
            dayOfWeek: Math.floor(index / 24),
            hour: index % 24,
            value: (index * 7) % 23,
          }))}
        />
      </Panel>
      <Panel title="Year">
        <CalendarHeatmap
          label="Sample active days in 2026"
          year={2026}
          days={wave(92, 5, 2).map((point, index) => ({
            day: point.day,
            value: index % 9 === 0 ? 0 : point.value,
          }))}
        />
      </Panel>
    </>
  );
}

const LABELS = [
  "Sample visitors per day",
  "Sample crystals earned per week",
  "Sample crystals in and out",
  "Sample activity by weekday and hour",
  "Sample active days in 2026",
];

const noPageScroll = () =>
  document.documentElement.scrollWidth <= document.documentElement.clientWidth;

async function open(part: ReactNode, mode: "light" | "dark", width: number) {
  await page.viewport(width, 900);
  await openSite("/", { mode, part });
}

test.each([
  ["light", 1440],
  ["dark", 390],
] as const)("the charts are accessible in %s at %ipx", async (mode, width) => {
  await open(<Charts />, mode, width);
  for (const label of LABELS)
    await expect
      .element(page.getByRole("group", { name: label }))
      .toBeVisible();
  await expect.poll(noPageScroll).toBe(true);
  await expectAccessible();
  for (const summary of document.querySelectorAll<HTMLElement>(
    ".statsChartTable summary",
  ))
    summary.click();
  for (const label of LABELS)
    await expect
      .element(page.getByRole("table", { name: label }))
      .toBeVisible();
  await expect.poll(noPageScroll).toBe(true);
  // A table that scrolls gets its tab stop a frame after it opens.
  await expect
    .poll(() =>
      [...document.querySelectorAll(".stormTableScroll")].every(
        (region) =>
          region.scrollWidth <= region.clientWidth + 1 ||
          region.getAttribute("tabindex") === "0",
      ),
    )
    .toBe(true);
  await expectAccessible();
});

test("a value is read by keyboard and by pointer", async () => {
  await open(
    <LineChart
      label="Sample line"
      series={[
        {
          name: "Sample",
          points: [
            { day: "2026-11-01", value: 4 },
            { day: "2026-11-03", value: 1_500_000 },
          ],
        },
      ]}
    />,
    "light",
    390,
  );
  const first = page.getByRole("img", { name: "Nov 1, 2026: Sample 4" });
  const gap = page.getByRole("img", { name: "Nov 2, 2026: Sample No data" });
  await expect.element(first).toBeInTheDocument();
  first.element().closest<SVGElement>("[tabindex]")?.focus();
  await expect.element(first).toHaveFocus();
  await expect
    .element(page.getByRole("tooltip"))
    .toHaveTextContent("Nov 1, 2026: Sample 4");
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(gap).toHaveFocus();
  await expect
    .element(page.getByRole("tooltip"))
    .toHaveTextContent("Nov 2, 2026: Sample No data");
  await userEvent.keyboard("{Escape}");
  await page.getByRole("img", { name: /1,500,000/ }).hover();
  await expect
    .element(page.getByRole("tooltip"))
    .toHaveTextContent("Nov 3, 2026: Sample 1,500,000");
  // One series needs no legend.
  expect(page.getByRole("list", { name: "Legend" }).query()).toBeNull();
});

test("charts without data say so, and zeros still draw", async () => {
  const points = [{ day: "2026-11-01", value: 0 }];
  await open(
    <Panel title="Empty">
      <LineChart label="No lines" series={[]} />
      <ColumnChart label="No columns" series={[{ name: "A", points: [] }]} />
      <WeekHourHeatmap label="No week" cells={[]} />
      <CalendarHeatmap label="No year" year={2026} days={[]} />
      <FlowChart label="No flow" sources={[]} sinks={[]} />
      <LineChart label="Zero line" series={[{ name: "A", points }]} />
      <ColumnChart label="Zero column" series={[{ name: "A", points }]} />
    </Panel>,
    "light",
    390,
  );
  for (const label of [
    "No lines",
    "No columns",
    "No week",
    "No year",
    "No flow",
  ])
    await expect
      .element(page.getByText(`${label}: nothing to show yet.`))
      .toBeVisible();
  for (const label of ["Zero line", "Zero column"])
    await expect
      .element(page.getByRole("group", { name: label }))
      .toBeVisible();
  await expectAccessible();
});
