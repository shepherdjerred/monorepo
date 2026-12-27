import { useEffect, useRef } from "react";
import { formatCalendarDayLabel } from "@shepherdjerred/storm-stats/client/format.ts";
import {
  EXPLORE_METRICS,
  type ExploreMetric,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { metrics } from "./explore-tools.tsx";
type Period = ExploreResponse["current"];

export function value(period: Period, metric: ExploreMetric) {
  return period.coverage === "unavailable" ? null : period[metric];
}

export function formatted(amount: number | null): string {
  return amount === null
    ? "—"
    : amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function change(current: Period, previous: Period, metric: ExploreMetric) {
  const currentValue = value(current, metric);
  const previousValue = value(previous, metric);
  if (currentValue === null || previousValue === null) return "No comparison";
  const delta = currentValue - previousValue;
  const sign = delta > 0 ? "+" : "";
  return sign + formatted(delta) + " vs " + formatted(previous[metric]);
}

function barHeight(amount: number | null, max: number) {
  if (amount === null || amount === 0) return 0;
  return Math.max(2, (amount * 100) / max);
}

function Trend({
  days,
  metric,
}: {
  days: ExploreResponse["days"];
  metric: ExploreMetric;
}) {
  const samples = days.map((pair) => value(pair.current, metric));
  if (samples.length < 2 || samples.includes(null)) return null;
  const points = samples.filter((amount) => amount !== null);
  const max = Math.max(...points);
  if (max === 0) return null;
  const line = points
    .map((point, i) =>
      [2 + (76 * i) / (points.length - 1), 26 - (24 * point) / max].join(","),
    )
    .join(" ");
  return (
    <svg aria-hidden="true" viewBox="0 0 80 28" className="metric-spark">
      <polyline
        points={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type Comparison = Pick<ExploreResponse, "current" | "previous" | "days">;

export function MetricCards({
  data,
  metric,
  onMetric,
  options = EXPLORE_METRICS,
}: {
  readonly data: Comparison;
  readonly metric: ExploreMetric;
  readonly onMetric: (metric: ExploreMetric) => void;
  readonly options?: readonly ExploreMetric[];
}) {
  const { current, previous, days } = data;
  return (
    <div className="explore-metrics">
      {options.map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed={metric === key}
          onClick={() => {
            onMetric(key);
          }}
        >
          {metrics[key]}
          <span className="metric-amount">
            <strong>{formatted(value(current, key))}</strong>
            <Trend days={days} metric={key} />
          </span>
          <span>{change(current, previous, key)}</span>
        </button>
      ))}
    </div>
  );
}

export function CompareDays({
  data,
  metric,
  selectedDay,
  onDay,
}: {
  readonly data: Comparison;
  readonly metric: ExploreMetric;
  readonly selectedDay?: string | undefined;
  readonly onDay: (day: string | undefined) => void;
}) {
  const { current, previous, days } = data;
  const scrollArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedDay === undefined) return;
    const area = scrollArea.current;
    const selection = area?.querySelector("[aria-pressed=true]");
    if (area === null || selection === null || selection === undefined) return;
    const edge = area.getBoundingClientRect();
    const item = selection.getBoundingClientRect();
    if (item.left < edge.left) area.scrollLeft += item.left - edge.left;
    if (item.right > edge.right) area.scrollLeft += item.right - edge.right;
  }, [selectedDay]);
  const max = Math.max(
    1,
    ...days.flatMap((pair) => [
      pair.current[metric] ?? 0,
      pair.previous[metric] ?? 0,
    ]),
  );
  return (
    <>
      {" "}
      <div className="explore-row explore-legend">
        <strong>{metrics[metric]}</strong>
        <span>
          {current.from} – {current.to} · {current.coverage}
        </span>
        <span>
          {previous.from} – {previous.to} · {previous.coverage}
        </span>
      </div>
      <div
        className="explore-chart"
        ref={scrollArea}
        role="group"
        aria-label={"Daily " + metrics[metric] + ", select a day for details"}
      >
        {days.map((pair) => {
          const day = pair.current.from;
          const amount = value(pair.current, metric);
          const prior = value(pair.previous, metric);
          const label =
            day +
            " · " +
            formatted(amount) +
            " (" +
            pair.current.coverage +
            "), " +
            pair.previous.from +
            " · " +
            formatted(prior) +
            " (" +
            pair.previous.coverage +
            ")";
          return (
            <button
              type="button"
              key={day}
              title={label}
              aria-label={label}
              aria-pressed={selectedDay === day}
              disabled={amount === null}
              onClick={() => {
                onDay(selectedDay === day ? undefined : day);
              }}
            >
              <span>{formatted(amount)}</span>
              <span className="explore-bars">
                <span
                  style={{ height: String(barHeight(amount, max)) + "%" }}
                />
                <span style={{ height: String(barHeight(prior, max)) + "%" }} />
              </span>
              <span>{formatCalendarDayLabel(day)}</span>
              <span className="explore-prior">vs {formatted(prior)}</span>
            </button>
          );
        })}
      </div>
      {selectedDay !== undefined &&
        days
          .filter((pair) => pair.current.from === selectedDay)
          .map(({ current: day }) => (
            <div className="chart-readout" key={day.from} role="status">
              <strong>
                {formatCalendarDayLabel(day.from)} · {formatted(day.players)}{" "}
                players
              </strong>
              <span>
                {day.newPlayers} new · {day.returningPlayers} returning ·{" "}
                {formatted(day.sessions)} sessions ·{" "}
                {formatted(day.activeHours)} active hours
              </span>
            </div>
          ))}
    </>
  );
}
