/** A survival arena from above, with its districts listed beside it. */
import type { CSSProperties, ReactNode } from "react";
import type {
  MarkerKind,
  PlanZone,
  SurvivalArena,
} from "@shepherdjerred/storm-stats/shared/next/games/arena-schema.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

const MARKERS: Readonly<
  Record<MarkerKind, { readonly letter: string; readonly label: string }>
> = {
  box: { letter: "?", label: "Mystery box" },
  power: { letter: "P", label: "Power" },
  runeforge: { letter: "R", label: "Runeforge" },
  perk: { letter: "+", label: "Perks" },
  part: { letter: "W", label: "Plane part" },
  food: { letter: "F", label: "Food" },
};

/** The colour scale runs from the cheapest paid district to the dearest. */
function shade(zone: PlanZone, zones: readonly PlanZone[]) {
  const paid = zones.flatMap(({ emeralds }) =>
    emeralds === 0 ? [] : emeralds,
  );
  const cheapest = Math.min(...paid);
  const span = Math.max(1, Math.max(...paid) - cheapest);
  const style: CSSProperties & { "--games-price": string } = {
    "--games-price": `${String((Math.max(0, zone.emeralds - cheapest) / span) * 100)}%`,
  };
  return { style, "data-open": zone.emeralds === 0 };
}

const part = (zone: PlanZone, below: boolean) =>
  zone.areas.filter((area) => area.below === below);

/** The name on as few short lines as it fits. */
function lines(name: string): string[] {
  const out: string[] = [];
  for (const word of name.split(" ")) {
    const last = out.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= 13)
      out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  return out;
}

const LINE = 3.4;
/** Where in a district's largest rectangle its name may go, best first. */
const SPOTS = [0.5, 0.3, 0.7, 0.18, 0.82];

function Label({
  zone,
  markers,
}: {
  readonly zone: PlanZone;
  readonly markers: SurvivalArena["markers"];
}): ReactNode {
  const [largest] = zone.areas.toSorted(
    (a, b) => b.width * b.depth - a.width * a.depth,
  );
  if (largest === undefined) return null;
  const x = largest.x + largest.width / 2;
  const names = lines(zone.name);
  const half = Math.max(...names.map((line) => line.length)) + 2;
  // Clear of the markers, so both can be read.
  const clear = (share: number) => {
    const middle = largest.z + largest.depth * share;
    return markers.every(
      (marker) =>
        Math.abs(marker.x - x) > half ||
        Math.abs(marker.z - middle) > (names.length * LINE) / 2 + 2,
    );
  };
  // A district below another is named near its foot, clear of the one above.
  const share = largest.below ? 0.85 : (SPOTS.find((s) => clear(s)) ?? 0.5);
  const y = largest.z + largest.depth * share;
  return (
    <text
      className="gamesPlanName"
      data-below={largest.below}
      textAnchor="middle"
    >
      {names.map((line, index) => (
        <tspan
          key={line}
          x={x}
          y={y + (index - (names.length - 1) / 2) * LINE + 1.1}
        >
          {line}
        </tspan>
      ))}
    </text>
  );
}

export function FloorPlan({
  arena,
  title,
}: {
  readonly arena: SurvivalArena;
  readonly title: string;
}): ReactNode {
  const areas = arena.zones.flatMap((zone) => zone.areas);
  const left = Math.min(...areas.map((area) => area.x)) - 1;
  const top = Math.min(...areas.map((area) => area.z)) - 1;
  const width = Math.max(...areas.map((a) => a.x + a.width)) + 1 - left;
  const depth = Math.max(...areas.map((a) => a.z + a.depth)) + 1 - top;
  const kinds = [...new Set(arena.markers.map((marker) => marker.kind))];
  return (
    <div className="gamesPlan">
      <div>
        <div
          className="gamesPlanScroll"
          role="region"
          aria-label={`${title} floor plan`}
          // Narrow screens scroll the plan, by keyboard too.
          tabIndex={0}
        >
          <svg
            viewBox={`${String(left)} ${String(top)} ${String(width)} ${String(depth)}`}
            role="img"
            aria-label={`${title} from above. The list of districts says what is in each.`}
          >
            {arena.zones.map((zone) => (
              <g
                key={zone.id}
                className="gamesZone"
                {...shade(zone, arena.zones)}
              >
                {part(zone, false).map((area) => (
                  <rect
                    key={`edge ${String(area.x)} ${String(area.z)}`}
                    className="gamesZoneEdge"
                    x={area.x}
                    y={area.z}
                    width={area.width}
                    height={area.depth}
                  />
                ))}
                {part(zone, false).map((area) => (
                  <rect
                    key={`${String(area.x)} ${String(area.z)}`}
                    x={area.x}
                    y={area.z}
                    width={area.width}
                    height={area.depth}
                  />
                ))}
              </g>
            ))}
            {arena.zones.flatMap((zone) =>
              part(zone, true).map((area) => (
                <rect
                  key={`${zone.id} ${String(area.x)} ${String(area.z)}`}
                  className="gamesZoneBelow"
                  x={area.x}
                  y={area.z}
                  width={area.width}
                  height={area.depth}
                />
              )),
            )}
            {arena.zones.map((zone) => (
              <Label key={zone.id} zone={zone} markers={arena.markers} />
            ))}
            {arena.markers.map((marker) => (
              <g
                key={`${marker.kind} ${String(marker.x)} ${String(marker.z)}`}
                className="gamesMarker"
                transform={`translate(${String(marker.x)} ${String(marker.z)})`}
              >
                <circle r="2.4" />
                <text textAnchor="middle" y="1.1">
                  {MARKERS[marker.kind].letter}
                </text>
              </g>
            ))}
          </svg>
        </div>
        <ul className="gamesLegend">
          {kinds.map((kind) => (
            <li key={kind}>
              <span className="gamesLegendMark" aria-hidden="true">
                {MARKERS[kind].letter}
              </span>
              {MARKERS[kind].label}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3>Emeralds to open</h3>
        <ul className="gamesPrices">
          {arena.zones
            .toSorted((a, b) => a.emeralds - b.emeralds)
            .map((zone) => {
              const inside = [
                ...new Set(
                  arena.markers
                    .filter((marker) => marker.zone === zone.id)
                    .map((marker) => MARKERS[marker.kind].label),
                ),
              ];
              return (
                <li
                  key={zone.id}
                  className="gamesPrice"
                  {...shade(zone, arena.zones)}
                >
                  <span>
                    {zone.name}
                    {inside.length === 0 ? null : (
                      <small className="stormMuted">{inside.join(", ")}</small>
                    )}
                  </span>
                  <b>
                    {zone.emeralds === 0 ? "Open" : formatInt(zone.emeralds)}
                  </b>
                </li>
              );
            })}
        </ul>
      </div>
    </div>
  );
}
