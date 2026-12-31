import type { ReactNode } from "react";
import {
  chartPaint,
  type ChartColor,
} from "@shepherdjerred/storm-stats/next/ui/charts/palette.ts";
import type { StormTrack } from "@shepherdjerred/storm-stats/shared/contract.ts";
import "@shepherdjerred/storm-stats/next/ui/charts/charts.css";

/** Each track's colour, on every part of the Perks pages. */
export const TRACK_COLORS: Readonly<Record<StormTrack, ChartColor>> = {
  shopkeeper: "gold",
  mechanic: "orange",
  spellcaster: "purple",
  governor: "blue",
};

export const trackPaint = (track: StormTrack) =>
  chartPaint(TRACK_COLORS[track]);

/** Makes the chart colours usable outside a chart. */
export function TrackColors({ children }: { readonly children: ReactNode }) {
  return <div className="statsChart statsPerksColors">{children}</div>;
}

/** Where a track's, level's or unlock's picture goes. */
export function ArtSlot() {
  return <span className="stormSlot" aria-hidden="true" />;
}

/** A level out of five as filled marks. */
export function Pips({
  track,
  level,
  max,
}: {
  readonly track: StormTrack;
  readonly level: number;
  readonly max: number;
}) {
  return (
    <span
      className="statsPips"
      role="img"
      aria-label={
        level === 0 ? "No levels" : `Level ${String(level)} of ${String(max)}`
      }
    >
      {Array.from({ length: max }, (_, index) => (
        <i
          key={index}
          style={index < level ? { background: trackPaint(track) } : undefined}
        />
      ))}
    </span>
  );
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
