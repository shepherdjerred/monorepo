import { z } from "zod";

/** What the public and staff listeners list and serve; also the ingest path. */
export const MAP_PICTURES_API_PATH = "/api/v1/map-pictures";

/**
 * Block coordinates of the picture's edges. The minimum edges are inside the
 * picture and the maximum edges are just outside it, so a block at `x` sits at
 * `(x - minX) / (maxX - minX)` of the width, and likewise for `z` and height.
 */
const MapPictureBoundsSchema = z
  .strictObject({
    minX: z.number().int(),
    minZ: z.number().int(),
    maxX: z.number().int(),
    maxZ: z.number().int(),
  })
  .refine((b) => b.maxX > b.minX && b.maxZ > b.minZ, "Bounds are empty");

const describedPicture = {
  /** `world-<map>`, or `town-<town UUID>`. */
  id: z.string().regex(/^(?:world|town)-[a-z0-9_-]{1,64}$/u),
  kind: z.enum(["world", "town"]),
  /** The LiveMap's map id, for example `frontier`. */
  map: z.string().regex(/^[a-z0-9_]{1,64}$/u),
  /** The town's name, or the map id for a world. */
  name: z.string().min(1).max(80),
  bounds: MapPictureBoundsSchema,
  width: z.number().int().positive().max(4096),
  height: z.number().int().positive().max(4096),
  capturedAt: z.iso.datetime(),
};

export const MapPictureSchema = z.strictObject({
  ...describedPicture,
  /** Changes whenever the picture does, so it can be cached for good. */
  url: z.string().startsWith(`${MAP_PICTURES_API_PATH}/`),
});
export type MapPicture = z.infer<typeof MapPictureSchema>;

export const MapPicturesResponseSchema = z.strictObject({
  pictures: z.array(MapPictureSchema),
});

const jobState = {
  /** Identifies the map data the picture was drawn from. */
  sourceDigest: z.string().regex(/^[0-9a-f]{64}$/u),
  /** Share of the picture that the LiveMap had drawn, from 0 to 1. */
  coverage: z.number().min(0).max(1),
};

/** What the map job reads back to decide which pictures need drawing. */
export const StoredMapPicturesSchema = z.strictObject({
  pictures: z.array(z.strictObject({ ...describedPicture, ...jobState })),
});
export type StoredMapPicture = z.infer<
  typeof StoredMapPicturesSchema
>["pictures"][number];

export const PutMapPictureSchema = z.strictObject({
  ...describedPicture,
  ...jobState,
  webp: z.base64(),
});
