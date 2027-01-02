/** Where the Skylands launch towers stand, seen from above. North is up. */
import {
  TOWERS,
  WORLD_FACTS,
} from "@shepherdjerred/storm-stats/shared/next/worlds-content.ts";

export function TowerMap() {
  const { radius } = WORLD_FACTS.skylands;
  return (
    <svg
      className="statsTowerMap"
      viewBox={`${String(-radius)} ${String(-radius)} ${String(2 * radius)} ${String(2 * radius)}`}
      role="img"
      aria-label={`${String(TOWERS.length)} launch towers: H at the centre, six inner towers (I) and twelve outer towers (O)`}
    >
      <circle className="statsTowerBorder" r={radius - 20} />
      {TOWERS.map(({ id, x, z }) => (
        <g key={id} transform={`translate(${String(x)} ${String(z)})`}>
          <circle r="170" />
          <text dy="0.35em">{id}</text>
        </g>
      ))}
    </svg>
  );
}
