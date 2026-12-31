import {
  dollars,
  longMonth,
  shortDollars,
} from "@shepherdjerred/finance/client/format.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { onThemeChange } from "./theme.ts";

export type HistoryPoint = {
  readonly month: string; // YYYY-MM
  readonly value: number;
};

/** A canvas cannot read a CSS variable, so the page works it out. */
function colorOf(root: HTMLElement, name: string): string {
  root.style.color = `var(${name})`;
  const { color } = getComputedStyle(root);
  root.style.color = "";
  return color;
}

function chartOptions(
  root: HTMLElement,
  onPoint: (index: number | null) => void,
): uPlot.Options {
  const axis = {
    stroke: () => colorOf(root, "--soft"),
    font: "12px 'Schibsted Grotesk Variable', system-ui, sans-serif",
    grid: { stroke: () => colorOf(root, "--line"), width: 1 },
    ticks: { show: false },
  };
  return {
    width: Math.max(root.clientWidth, 1),
    height: Math.max(root.clientHeight, 1),
    tzDate: (seconds) => uPlot.tzDate(new Date(seconds * 1e3), "Etc/UTC"),
    legend: { show: false },
    padding: [8, 20, 0, 0],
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
        size: 62,
        values: (_chart, ticks) => ticks.map((tick) => shortDollars(tick)),
      },
    ],
    series: [
      {},
      {
        stroke: () => colorOf(root, "--accent"),
        width: 2,
        points: { show: false },
      },
    ],
    hooks: {
      setCursor: [
        (chart) => {
          onPoint(chart.cursor.idx ?? null);
        },
      ],
    },
  };
}

/** Month ends joined by a line. Point at it to read one. */
export function LineChart({
  points,
  label,
  today,
}: {
  readonly points: readonly HistoryPoint[];
  readonly label: string;
  readonly today: string;
}) {
  const chart = useRef<uPlot | null>(null);
  const [active, setActive] = useState<number | null>(null);

  const mount = useCallback((root: HTMLDivElement | null) => {
    if (root === null) return;
    const plot = new uPlot(chartOptions(root, setActive), [[], []], root);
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
    chart.current?.setData([
      points.map(({ month }) => Date.parse(`${month}-01T00:00:00Z`) / 1e3),
      points.map(({ value }) => value),
    ]);
  }, [points]);

  const point = active === null ? undefined : points[active];
  return (
    <div className="chart" role="img" aria-label={label}>
      <div ref={mount} className="chart-plot" />
      {point === undefined || active === null ? null : (
        <p
          className="chart-tip"
          style={{
            "--x": active / Math.max(points.length - 1, 1),
          }}
        >
          <b>{dollars(point.value)}</b> {longMonth(point.month, today)}
        </p>
      )}
    </div>
  );
}
