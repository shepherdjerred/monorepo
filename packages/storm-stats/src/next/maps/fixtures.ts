import type { MapPicture } from "@shepherdjerred/storm-stats/shared/map-pictures.ts";

/** A made-up picture's description, for tests. Its address answers nothing. */
export function pictureOf(id: string, name: string): MapPicture {
  const town = id.startsWith("town-");
  return {
    id,
    kind: town ? "town" : "world",
    map: town ? "frontier" : name,
    name,
    bounds: { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 },
    width: 400,
    height: 400,
    capturedAt: "2026-12-30T10:40:00.000Z",
    url: `/api/v1/map-pictures/${id}.webp`,
  };
}
