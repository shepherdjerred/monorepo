/** Where the Skylands launch towers stand, seen from above. North is up. */
import { DataTable } from "@shepherdjerred/storm-theme/react";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { MapView } from "@shepherdjerred/storm-stats/next/maps/map-view.tsx";
import { useMapPictures } from "@shepherdjerred/storm-stats/next/maps/use-map-pictures.ts";
import {
  TOWERS,
  WORLD_FACTS,
} from "@shepherdjerred/storm-stats/shared/next/worlds-content.ts";

function Towers() {
  return TOWERS.map(({ id, x, z }) => (
    <g key={id} transform={`translate(${String(x)} ${String(z)})`}>
      <circle r="170" />
      <text dy="0.35em">{id}</text>
    </g>
  ));
}

const LABEL = `${String(TOWERS.length)} launch towers: H at the centre, six inner towers (I) and twelve outer towers (O)`;

function blocks(from: number, ahead: string, behind: string): string {
  if (from === 0) return "Centre line";
  return `${formatInt(Math.abs(from))} ${from > 0 ? ahead : behind}`;
}

/** The map's positions in words, for those who can't or would rather not see it. */
function Positions() {
  return (
    <details className="statsTowerTable">
      <summary>Tower positions</summary>
      <DataTable
        caption="Launch towers, in blocks from the centre of Skylands"
        rows={TOWERS}
        rowKey={(tower) => tower.id}
        columns={[
          {
            key: "id",
            header: "Tower",
            rowHeader: true,
            cell: (tower) => tower.id,
          },
          {
            key: "x",
            header: "East or west",
            align: "end",
            cell: (tower) => blocks(tower.x, "east", "west"),
          },
          {
            key: "z",
            header: "North or south",
            align: "end",
            cell: (tower) => blocks(tower.z, "south", "north"),
          },
        ]}
      />
    </details>
  );
}

/** On the Skylands picture when there is one, and on a plain ring when not. */
function Drawing() {
  const { radius } = WORLD_FACTS.skylands;
  const picture = useMapPictures().world("skylands");
  if (picture !== undefined)
    return (
      <div className="statsTowerMap statsTowerPicture">
        <MapView picture={picture} label={`Skylands from above with ${LABEL}`}>
          <Towers />
        </MapView>
      </div>
    );
  return (
    <svg
      className="statsTowerMap"
      viewBox={`${String(-radius)} ${String(-radius)} ${String(2 * radius)} ${String(2 * radius)}`}
      role="img"
      aria-label={LABEL}
    >
      <circle className="statsTowerBorder" r={radius - 20} />
      <Towers />
    </svg>
  );
}

export function TowerMap() {
  return (
    <>
      <Drawing />
      <Positions />
    </>
  );
}
