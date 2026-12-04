import type { CSSProperties } from "react";
import { cn } from "#src/lib/cn.ts";

export type WinRateRange = { low: number; high: number };

export type WinRateBarProps = {
  /** Win rate in percent, 0 to 100. */
  value: number;
  /**
   * `bar` fills a track from the left, as in a ranking. `range` marks the value
   * with a dot on a track and can show a likely range, as on a public page.
   */
  variant?: "bar" | "range";
  /** Fills the bar in the brand colour: the row that is the viewer. */
  you?: boolean;
  /** Shows the number beside a `bar`. */
  showValue?: boolean;
  /** Marks 50%. A `range` labels it "50%, even". */
  even?: boolean;
  /** The likely range, in percent, for a `range`. */
  range?: WinRateRange;
  /** The percent span a `range` track covers. Defaults to 40 to 60. */
  domain?: readonly [number, number];
  /** Replaces the generated summary. */
  label?: string;
  className?: string;
};

/** A rate always shows one decimal: "65.0%", "51.8%", so a column lines up. */
export function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function assertPercent(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new RangeError(
      `${name} must be a percent from 0 to 100: ${String(value)}`,
    );
  }
}

/** Where a percent sits on a track that spans `domain`, as a CSS percent. */
export function trackPosition(
  value: number,
  domain: readonly [number, number],
): number {
  const [min, max] = domain;
  const position = ((value - min) / (max - min)) * 100;
  // Three decimals keep the inline style short and free of float noise.
  return Math.round(Math.min(100, Math.max(0, position)) * 1000) / 1000;
}

/** Which way a label sits against the point it names. */
export type LabelAlign = "start" | "center" | "end";

export type RangeLabelLayout = {
  /** The "50%, even" label: beside the tick below the track, or above it. */
  even: { align: LabelAlign; placement: "below" | "above" };
  low: LabelAlign;
  high: LabelAlign;
};

// A range track is at least about 300px wide where a page puts one (a phone
// panel); the labels are 13px text. Laid out at that width, a pair that fits
// there fits on every wider track too.
const TRACK_PX = 300;
const END_LABEL_PX = 40;
const EVEN_LABEL_PX = 64;
const LABEL_GAP_PX = 6;

type Box = { left: number; right: number };
type Anchors = Record<LabelAlign, number>;

/** How far a label's width sits left of its point, per alignment. */
const EVEN_ANCHORS: Anchors = { start: 0, center: 0.5, end: 0.88 };
const LOW_ANCHORS: Anchors = { start: 0, center: 0.5, end: 1 };
const HIGH_ANCHORS: Anchors = { start: 0, center: 0.3, end: 1 };

/** Where a label spans when `anchor` of its width sits left of `at`. */
function boxAt(at: number, width: number, anchor: number): Box {
  const left = at - width * anchor;
  return { left, right: left + width };
}

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right + LABEL_GAP_PX && b.left < a.right + LABEL_GAP_PX;
}

/** The alignment that keeps a label inside the track, `preferred` when it already fits. */
function keepInside(
  at: number,
  width: number,
  anchors: Anchors,
  preferred: LabelAlign,
): LabelAlign {
  const box = boxAt(at, width, anchors[preferred]);
  if (box.left < 0) return "start";
  if (box.right > TRACK_PX) return "end";
  return preferred;
}

/**
 * Where each label of a range track goes so none overlaps another or leaves
 * the track. Positions are the percents along the track; the labels are laid
 * out at a narrow track width, from those percents alone, so the server and
 * the browser agree. A bound near 50% would write "48.8%" over "50%, even":
 * the "even" label then moves above the track, where nothing else is. Two
 * bounds that sit close lean apart, the low one left and the high one right.
 */
export function rangeLabelLayout(props: {
  even: number | undefined;
  bounds: { low: number; high: number } | undefined;
}): RangeLabelLayout {
  const ends = endLabels(props.bounds);
  if (props.even === undefined) {
    return { even: { align: "end", placement: "below" }, ...ends.align };
  }
  const evenAt = pixels(props.even);
  const align = keepInside(evenAt, EVEN_LABEL_PX, EVEN_ANCHORS, "end");
  const evenBox = boxAt(evenAt, EVEN_LABEL_PX, EVEN_ANCHORS[align]);
  const collides = ends.boxes.some((box) => overlaps(evenBox, box));
  return {
    even: { align, placement: collides ? "above" : "below" },
    ...ends.align,
  };
}

function pixels(position: number): number {
  return (position / 100) * TRACK_PX;
}

/** The bounds' alignments, and where their labels then span. */
function endLabels(bounds: { low: number; high: number } | undefined): {
  align: { low: LabelAlign; high: LabelAlign };
  boxes: Box[];
} {
  if (bounds === undefined) {
    return { align: { low: "center", high: "center" }, boxes: [] };
  }
  const lowAt = pixels(bounds.low);
  const highAt = pixels(bounds.high);
  let low = keepInside(lowAt, END_LABEL_PX, LOW_ANCHORS, "center");
  let high = keepInside(highAt, END_LABEL_PX, HIGH_ANCHORS, "center");
  const spans = (): Box[] => [
    boxAt(lowAt, END_LABEL_PX, LOW_ANCHORS[low]),
    boxAt(highAt, END_LABEL_PX, HIGH_ANCHORS[high]),
  ];
  const [lowBox, highBox] = spans();
  if (
    lowBox !== undefined &&
    highBox !== undefined &&
    overlaps(lowBox, highBox)
  ) {
    low = "end";
    high = "start";
  }
  return { align: { low, high }, boxes: spans() };
}

function boundPositions(
  range: WinRateRange | undefined,
  domain: readonly [number, number],
): { low: number; high: number } | undefined {
  return range === undefined
    ? undefined
    : {
        low: trackPosition(range.low, domain),
        high: trackPosition(range.high, domain),
      };
}

function summarize(props: {
  value: number;
  variant: "bar" | "range";
  even: boolean;
  range: WinRateRange | undefined;
}): string {
  const { value, variant, even, range } = props;
  if (variant === "bar") {
    return `Win rate ${formatPercent(value)}.`;
  }
  const rangeText =
    range === undefined
      ? ""
      : `, likely between ${formatPercent(range.low)} and ${formatPercent(range.high)}`;
  const evenText = even ? " 50% is an even game." : "";
  return `${formatPercent(value)}${rangeText}.${evenText}`;
}

function percentStyle(position: number): CSSProperties {
  return { left: `${String(position)}%` };
}

/** A win rate as a bar or as a dot on a track. */
export function WinRateBar({
  value,
  variant = "bar",
  you = false,
  showValue = true,
  even = false,
  range,
  domain = [40, 60],
  label,
  className,
}: WinRateBarProps) {
  assertPercent("value", value);
  if (range !== undefined) {
    assertPercent("range.low", range.low);
    assertPercent("range.high", range.high);
    if (range.low > range.high) {
      throw new RangeError("range.low must not exceed range.high");
    }
  }
  const summary = label ?? summarize({ value, variant, even, range });

  if (variant === "bar") {
    return (
      <span
        className={cn("scout-win-rate", className)}
        data-variant="bar"
        data-you={you ? "true" : undefined}
      >
        <span className="scout-win-rate__track" role="img" aria-label={summary}>
          <span
            className="scout-win-rate__fill"
            style={{ width: `${String(value)}%` }}
          />
          {even ? (
            <span
              className="scout-win-rate__even"
              style={percentStyle(50)}
              aria-hidden="true"
            />
          ) : null}
        </span>
        {showValue ? (
          <b className="scout-win-rate__value" aria-hidden="true">
            {formatPercent(value)}
          </b>
        ) : null}
      </span>
    );
  }

  const evenPosition = trackPosition(50, domain);
  const labels = rangeLabelLayout({
    even: even ? evenPosition : undefined,
    bounds: boundPositions(range, domain),
  });
  return (
    <span
      className={cn("scout-win-rate", className)}
      data-variant="range"
      role="img"
      aria-label={summary}
    >
      <span className="scout-win-rate__rail" />
      {even ? (
        <span
          className="scout-win-rate__even"
          style={percentStyle(evenPosition)}
        >
          <span
            data-align={labels.even.align}
            data-placement={labels.even.placement}
          >
            50%, even
          </span>
        </span>
      ) : null}
      {range === undefined ? null : (
        <>
          <span
            className="scout-win-rate__band"
            style={{
              left: `${String(trackPosition(range.low, domain))}%`,
              width: `${String(Math.round((trackPosition(range.high, domain) - trackPosition(range.low, domain)) * 1000) / 1000)}%`,
            }}
          />
          <span
            className="scout-win-rate__end"
            data-end="low"
            data-align={labels.low}
            style={percentStyle(trackPosition(range.low, domain))}
          >
            {formatPercent(range.low)}
          </span>
          <span
            className="scout-win-rate__end"
            data-end="high"
            data-align={labels.high}
            style={percentStyle(trackPosition(range.high, domain))}
          >
            {formatPercent(range.high)}
          </span>
        </>
      )}
      <span
        className="scout-win-rate__dot"
        style={percentStyle(trackPosition(value, domain))}
      />
    </span>
  );
}
