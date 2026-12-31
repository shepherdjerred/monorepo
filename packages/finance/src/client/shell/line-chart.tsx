import {
  dollars,
  longMonth,
  percentOfBps,
  shortDollars,
} from "@shepherdjerred/finance/client/format.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { onThemeChange } from "./theme.ts";

export type ChartLine = {
  readonly name: string;
  /** Written at the end of the line, when `name` is too long to fit there. */
  readonly shortName?: string;
  /** A CSS variable, e.g. `--pay`. */
  readonly color: string;
  readonly isDashed?: boolean;
  /** One for each month. Null is not known: the line breaks there. */
  readonly values: readonly (number | null)[];
};

export type ChartProps = {
  readonly months: readonly string[]; // YYYY-MM, oldest first
  readonly lines: readonly ChartLine[];
  readonly label: string;
  readonly today: string;
  readonly unit?: "dollars" | "bps" | "points";
  /** The first months that are shaded as incomplete. */
  readonly shaded?: number;
  /** Names to leave room for, to line up with a chart above or below. */
  readonly roomFor?: readonly string[];
  /** Mark every reading, for lines with few of them. */
  readonly hasDots?: boolean;
};

type Unit = NonNullable<ChartProps["unit"]>;

const FONT = "12px 'Schibsted Grotesk Variable', system-ui, sans-serif";
const AXIS_WIDTH = 62;
const LABEL_HEIGHT = 16;
const LABEL_GAP = 22;

function valueText(value: number, unit: Unit): string {
  if (unit === "dollars") return dollars(value);
  return unit === "bps" ? percentOfBps(value) : String(value);
}

function tickText(value: number, unit: Unit): string {
  return unit === "dollars" ? shortDollars(value) : valueText(value, unit);
}

/** A canvas cannot read a CSS variable, so the page works it out. */
function colorOf(root: HTMLElement, name: string): string {
  root.style.color = `var(${name})`;
  const { color } = getComputedStyle(root);
  root.style.color = "";
  return color;
}

function endName(line: ChartLine): string {
  return line.shortName ?? line.name;
}

/** Room on the right for the longest name. One line needs none. */
function labelRoom({
  lines,
  roomFor = lines.length < 2 ? [] : lines.map((line) => endName(line)),
}: ChartProps): number {
  if (roomFor.length === 0) return 20;
  const context = document.createElement("canvas").getContext("2d");
  if (context === null) throw new Error("This browser cannot draw charts");
  context.font = FONT;
  return (
    LABEL_GAP +
    Math.ceil(
      Math.max(...roomFor.map((name) => context.measureText(name).width)),
    )
  );
}

/** Names each line where it ends, moved apart when they end close together. */
function drawNames(
  chart: uPlot,
  root: HTMLElement,
  lines: readonly ChartLine[],
): void {
  if (lines.length < 2) return;
  const { ctx, bbox } = chart;
  const scale = uPlot.pxRatio;
  const step = LABEL_HEIGHT * scale;
  const ends = lines
    .flatMap((line) => {
      const last = line.values.findLast((value) => value !== null);
      return typeof last === "number"
        ? [{ line, y: chart.valToPos(last, "y", true) }]
        : [];
    })
    .toSorted((a, b) => a.y - b.y);
  let lowest = bbox.top + step / 2;
  const placed = ends.map((end) => {
    const y = Math.max(end.y, lowest);
    lowest = y + step;
    return { ...end, y };
  });
  const overflow = Math.max(0, lowest - step / 2 - (bbox.top + bbox.height));
  ctx.save();
  ctx.font = `${String(12 * scale)}px 'Schibsted Grotesk Variable', system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const x = bbox.left + bbox.width;
  for (const { line, y } of placed) {
    ctx.fillStyle = colorOf(root, line.color);
    for (const [start, width] of line.isDashed === true
      ? ([
          [6, 4],
          [11, 4],
        ] as const)
      : ([[6, 9]] as const)) {
      ctx.fillRect(
        x + start * scale,
        y - overflow - scale,
        width * scale,
        2 * scale,
      );
    }
    ctx.fillStyle = colorOf(root, "--ink");
    ctx.fillText(endName(line), x + 19 * scale, y - overflow);
  }
  ctx.restore();
}

function shade(chart: uPlot, root: HTMLElement, count: number): void {
  const months = chart.data[0];
  const last = months[count - 1];
  if (count === 0 || last === undefined) return;
  const { ctx, bbox } = chart;
  const next = months[count];
  const right = chart.valToPos(
    next === undefined ? last : (last + next) / 2,
    "x",
    true,
  );
  ctx.save();
  ctx.fillStyle = colorOf(root, "--wash");
  ctx.fillRect(
    bbox.left,
    bbox.top,
    Math.min(right - bbox.left, bbox.width),
    bbox.height,
  );
  ctx.restore();
}

/** Readings with nothing on either side, which no line would show. */
function loneReadings(chart: uPlot, series: number): number[] {
  const values = chart.data[series] ?? [];
  return [...values.keys()].filter(
    (index) =>
      typeof values[index] === "number" &&
      typeof values[index - 1] !== "number" &&
      typeof values[index + 1] !== "number",
  );
}

function chartOptions(
  root: HTMLElement,
  onPoint: (index: number | null) => void,
  current: () => ChartProps,
): uPlot.Options {
  const { lines, unit = "dollars", hasDots = false } = current();
  const axis = {
    stroke: () => colorOf(root, "--soft"),
    font: FONT,
    grid: { stroke: () => colorOf(root, "--line"), width: 1 },
    ticks: { show: false },
  };
  return {
    width: Math.max(root.clientWidth, 1),
    height: Math.max(root.clientHeight, 1),
    tzDate: (seconds) => uPlot.tzDate(new Date(seconds * 1e3), "Etc/UTC"),
    legend: { show: false },
    padding: [8, labelRoom(current()), 0, 0],
    cursor: {
      y: false,
      drag: { x: false, y: false },
      points: { size: 9, width: 2, stroke: () => colorOf(root, "--bg") },
    },
    scales: { x: { time: true } },
    axes: [
      { ...axis, grid: { show: false }, space: 64 },
      {
        ...axis,
        size: AXIS_WIDTH,
        values: (_chart, ticks) => ticks.map((tick) => tickText(tick, unit)),
      },
    ],
    series: [
      {},
      ...lines.map(({ color, isDashed = false }) => ({
        stroke: () => colorOf(root, color),
        width: 2,
        ...(isDashed ? { dash: [6, 4] } : {}),
        points: {
          show: hasDots,
          size: 8,
          width: 0,
          fill: () => colorOf(root, color),
          ...(hasDots ? {} : { filter: loneReadings }),
        },
      })),
    ],
    hooks: {
      drawClear: [
        (chart) => {
          shade(chart, root, current().shaded ?? 0);
        },
      ],
      draw: [
        (chart) => {
          drawNames(chart, root, current().lines);
        },
      ],
      setCursor: [
        (chart) => {
          onPoint(chart.cursor.idx ?? null);
        },
      ],
    },
  };
}

function Tip({
  index,
  chart,
}: {
  readonly index: number;
  readonly chart: ChartProps;
}) {
  const { months, lines, today, unit = "dollars" } = chart;
  const month = months[index];
  if (month === undefined) return null;
  const [only, ...others] = lines;
  const position = {
    "--x": index / Math.max(months.length - 1, 1),
    "--room": `${String(labelRoom(chart))}px`,
  };
  const text = (value: number | null | undefined) =>
    typeof value === "number" ? valueText(value, unit) : "Not known";
  return (
    <div className="chart-tip" style={position}>
      {others.length === 0 ? (
        <p>
          <b>{text(only?.values[index])}</b> {longMonth(month, today)}
        </p>
      ) : (
        <>
          <p>{longMonth(month, today)}</p>
          {lines.map((line) => (
            <p key={line.name}>
              <b>{text(line.values[index])}</b> {line.name}
            </p>
          ))}
        </>
      )}
    </div>
  );
}

function Plot(props: ChartProps) {
  const { months, lines, label } = props;
  const chart = useRef<uPlot | null>(null);
  const latest = useRef(props);
  const [active, setActive] = useState<number | null>(null);

  const mount = useCallback((root: HTMLDivElement | null) => {
    if (root === null) return;
    const plot = new uPlot(
      chartOptions(root, setActive, () => latest.current),
      [[], ...latest.current.lines.map(() => [])],
      root,
    );
    chart.current = plot;
    const resize = new ResizeObserver(() => {
      if (root.clientWidth > 0) {
        plot.setSize({ width: root.clientWidth, height: root.clientHeight });
      }
    });
    resize.observe(root);
    const stopFollowing = onThemeChange(() => {
      plot.redraw();
    });
    return () => {
      stopFollowing();
      resize.disconnect();
      plot.destroy();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    latest.current = props;
    chart.current?.setData([
      months.map((month) => Date.parse(`${month}-01T00:00:00Z`) / 1e3),
      ...lines.map(({ values }) => [...values]),
    ]);
  }, [props, months, lines]);

  return (
    <div className="chart" role="img" aria-label={label}>
      <div ref={mount} className="chart-plot" />
      {active === null ? null : <Tip chart={props} index={active} />}
    </div>
  );
}

/** Months joined by lines, broken where nothing is known. Point to read one. */
export function LineChart(props: ChartProps) {
  // The drawing code takes its lines once, so other lines are another chart.
  return (
    <Plot
      key={props.lines.map((line) => `${line.name}:${line.color}`).join("|")}
      {...props}
    />
  );
}
