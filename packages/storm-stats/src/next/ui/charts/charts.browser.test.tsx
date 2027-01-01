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
import { Sparkline } from "./sparkline.tsx";

// Every value here is made up.
const day = (index: number) =>
  new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10);
const wave = (length: number, size: number, shift: number) =>
  Array.from({ length }, (_, index) => ({
    day: day(index),
    value: Math.round(size * (1.2 + Math.sin((index + shift) / 4))),
  }));

const EARNED = [
  "Sample quests",
  "Sample events",
  "Sample shops",
  "Sample milestones",
  "Sample arena",
  "Sample rounds",
  "Sample gifts",
  "Sample grants",
  "Sample travel, plots and other",
];
const SPENT = [
  "Sample travel, plots and other",
  "Sample tracks",
  "Sample shops",
];

const columnSeries = [
  ...EARNED.map((name, category) => ({
    name,
    points: Array.from({ length: 14 }, (_, index) => ({
      day: day(index),
      value: (9 - category) * 120 + ((index * (category + 3)) % 7) * 90,
    })),
  })),
  ...SPENT.map((name, category) => ({
    name,
    direction: "down" as const,
    points: Array.from({ length: 14 }, (_, index) => ({
      day: day(index),
      value: (3 - category) * 260 + ((index * 5) % 6) * 110,
    })),
  })),
];

const SOURCES = [
  { name: "Sample gifts", value: 25_000 },
  { name: "Sample grants", value: 13_600 },
  { name: "Sample quests", value: 5700 },
  { name: "Sample events", value: 4100 },
  { name: "Sample shops", value: 2200 },
  { name: "Sample milestones", value: 640 },
  { name: "Sample arena", value: 250 },
  { name: "Sample rounds", value: 80 },
  { name: "A source with a very long sample name", value: 40 },
  { name: "Sample travel, plots and other", value: 30 },
];

const SINKS = [
  {
    name: "Sample travel, plots and other",
    value: 13_000,
    parts: [
      { name: "Sample teleports", value: 8000 },
      { name: "Sample plot rent", value: 2700 },
      { name: "Sample gates", value: 1400 },
      { name: "Sample town upkeep", value: 900 },
    ],
  },
  { name: "Sample tracks", value: 3600 },
  { name: "Sample shops", value: 620 },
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
        <ColumnChart label="Sample crystals per day" series={columnSeries} />
      </Panel>
      <Panel title="Flow">
        <FlowChart
          label="Sample crystals in and out"
          totalName="Players"
          surplusName="Kept by players"
          sources={SOURCES}
          sinks={SINKS}
        />
      </Panel>
      <Panel title="Prices">
        <Sparkline label="Sample price" points={wave(14, 20, 3)} />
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

const points = (value: number) => [{ day: "2026-11-01", value }];

const LABELS = [
  "Sample visitors per day",
  "Sample crystals per day",
  "Sample crystals in and out",
  "Sample activity by weekday and hour",
  "Sample active days in 2026",
];

function style(selector: string) {
  const element = document.querySelector(selector);
  return element === null ? undefined : getComputedStyle(element);
}

const noPageScroll = () =>
  document.documentElement.scrollWidth <= document.documentElement.clientWidth;

async function open(part: ReactNode, mode: "light" | "dark", width: number) {
  await page.viewport(width, 900);
  await openSite("/", { mode, part });
  // In the app storm-theme's script sets this; the test page has no script.
  document.documentElement.dataset["stormMode"] = mode;
}

test.each([
  ["light", 1440],
  ["dark", 390],
] as const)("the charts are accessible in %s at %ipx", async (mode, width) => {
  await open(<Charts />, mode, width);
  // The stylesheet is in force: lines aren't filled, the legend has no dots.
  expect(style(".statsChartLine")?.fill).toBe("none");
  expect(style(".statsChartLegend")?.listStyleType).toBe("none");
  // The category colours follow the mode.
  const gold = document.querySelector(".statsChartSwatch");
  expect(gold === null ? "" : getComputedStyle(gold).backgroundColor).toBe(
    mode === "light" ? "rgb(168, 121, 0)" : "rgb(194, 143, 0)",
  );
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

test("columns that go down give their parts and both totals", async () => {
  await open(
    <Panel title="Both ways">
      <ColumnChart
        label="Sample both ways"
        series={[
          { name: "Shops", color: "green", points: points(30) },
          { name: "Quests", color: "gold", points: points(70) },
          {
            name: "Shops",
            color: "green",
            direction: "down",
            points: points(25),
          },
        ]}
      />
    </Panel>,
    "light",
    1440,
  );
  await expect
    .element(
      page.getByRole("img", {
        name: "Nov 1, 2026: Earned 100 (Shops 30; Quests 70). Spent 25 (Shops 25)",
      }),
    )
    .toBeInTheDocument();
  // One legend entry for a category that goes both ways.
  expect(
    page.getByRole("list", { name: "Legend" }).element().children,
  ).toHaveLength(2);
  // No axis label has a minus sign.
  for (const tick of document.querySelectorAll(".statsChartPlot text"))
    expect(tick.textContent).not.toContain("-");
  document.querySelector<HTMLElement>(".statsChartTable summary")?.click();
  for (const name of [
    "Shops earned",
    "Shops spent",
    "Total earned",
    "Total spent",
  ])
    await expect
      .element(page.getByRole("columnheader", { name }))
      .toBeVisible();
  await expectAccessible();
});

test("a lone series that goes down is read with its value and side", async () => {
  await open(
    <Panel title="One way down">
      <ColumnChart
        label="Sample spent only"
        series={[{ name: "Shops", direction: "down", points: points(25) }]}
      />
    </Panel>,
    "light",
    1440,
  );
  const column = page.getByRole("img", { name: "Nov 1, 2026: Spent 25" });
  await expect.element(column).toBeInTheDocument();
  await column.hover();
  await expect
    .element(page.getByRole("tooltip"))
    .toHaveTextContent("Nov 1, 2026: Spent 25");
});

test("a sparkline is named by its first and last values", async () => {
  await open(
    <Panel title="Price">
      <Sparkline
        label="Sample price"
        points={[
          { day: "2026-11-01", value: 30 },
          { day: "2026-11-02", value: null },
          { day: "2026-11-03", value: 28.5 },
        ]}
      />
    </Panel>,
    "light",
    390,
  );
  await expect
    .element(
      page.getByRole("img", {
        name: "Sample price: from 30 on Nov 1, 2026 to 28.5 on Nov 3, 2026",
      }),
    )
    .toBeVisible();
  await expectAccessible();
});

test("charts without data say so, and zeros still draw", async () => {
  await open(
    <Panel title="Empty">
      <LineChart label="No lines" series={[]} />
      <ColumnChart label="No columns" series={[{ name: "A", points: [] }]} />
      <WeekHourHeatmap label="No week" cells={[]} />
      <CalendarHeatmap label="No year" year={2026} days={[]} />
      <FlowChart label="No flow" sources={[]} sinks={[]} />
      <LineChart
        label="Zero line"
        series={[{ name: "A", points: points(0) }]}
      />
      <ColumnChart
        label="Zero column"
        series={[{ name: "A", points: points(0) }]}
      />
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
