/** Where the Skylands launch towers stand, seen from above. North is up. */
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

/** On the Skylands picture when there is one, and on a plain ring when not. */
export function TowerMap() {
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
