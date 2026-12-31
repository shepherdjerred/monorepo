import type { ReactNode } from "react";
import type { MapPicture } from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { edgePath, fillPath, type Chunk } from "./land-path.ts";
import "./maps.css";

/**
 * An overhead picture with shapes drawn over it in block coordinates. Callers
 * mark places only: no player, home, grave or private Stargate.
 */
export function MapView({
  picture,
  label,
  land = [],
  children,
}: {
  readonly picture: MapPicture;
  /** What the picture shows, for those who can't see it. */
  readonly label: string;
  /** Claimed land to outline, one entry for each town. */
  readonly land?: readonly {
    readonly name: string;
    readonly chunks: readonly Chunk[];
  }[];
  /** More SVG, in block coordinates. */
  readonly children?: ReactNode;
}) {
  const { minX, minZ, maxX, maxZ } = picture.bounds;
  return (
    <div className="mapsView">
      <img
        src={picture.url}
        width={picture.width}
        height={picture.height}
        alt={label}
        loading="lazy"
      />
      <svg
        viewBox={`${String(minX)} ${String(minZ)} ${String(maxX - minX)} ${String(maxZ - minZ)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {land.map(({ name, chunks }) => (
          <g key={name} className="mapsLand">
            <path className="mapsLandFill" d={fillPath(chunks)} />
            <path className="mapsLandEdge" d={edgePath(chunks)} />
          </g>
        ))}
        {children}
      </svg>
    </div>
  );
}
