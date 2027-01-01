import { z } from "zod";

const LngLatPairSchema = z
  .tuple([z.number(), z.number()])
  .rest(z.number())
  .transform((coords): [number, number] => [coords[0], coords[1]]);

const GlGeometrySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: LngLatPairSchema }),
  z.object({
    type: z.literal("LineString"),
    coordinates: z.array(LngLatPairSchema).min(2),
  }),
  z.object({
    type: z.literal("Polygon"),
    coordinates: z.array(z.array(LngLatPairSchema).min(3)).min(1),
  }),
]);

const GlFeatureSchema = z.object({
  type: z.literal("Feature"),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  geometry: GlGeometrySchema,
});

type GlFeature = {
  readonly type: "Feature";
  readonly properties: Record<string, unknown>;
  readonly geometry: z.infer<typeof GlGeometrySchema>;
};

export function collectGeoJsonPoints(
  node: unknown,
  out: [number, number][],
): void {
  if (Array.isArray(node)) {
    if (
      node.length >= 2 &&
      typeof node[0] === "number" &&
      typeof node[1] === "number"
    ) {
      out.push([node[0], node[1]]);
      return;
    }
    for (const item of node) {
      collectGeoJsonPoints(item, out);
    }
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (
        k === "coordinates" ||
        k === "geometry" ||
        k === "geometries" ||
        k === "features"
      ) {
        collectGeoJsonPoints(v, out);
      }
    }
  }
}

function parseSingleFeature(candidate: unknown): GlFeature | null {
  const feat = GlFeatureSchema.safeParse(candidate);
  if (feat.success) {
    return {
      type: "Feature",
      properties: feat.data.properties ?? {},
      geometry: feat.data.geometry,
    };
  }
  const geom = GlGeometrySchema.safeParse(candidate);
  return geom.success
    ? { type: "Feature", properties: {}, geometry: geom.data }
    : null;
}

export function toMapLibreGeoJson(raw: Record<string, unknown>): {
  readonly type: "FeatureCollection";
  readonly features: GlFeature[];
} | null {
  const features: GlFeature[] = [];
  if (raw["type"] === "FeatureCollection" && Array.isArray(raw["features"])) {
    for (const item of raw["features"]) {
      const parsed = parseSingleFeature(item);
      if (parsed !== null) features.push(parsed);
    }
  } else {
    const parsed = parseSingleFeature(raw);
    if (parsed !== null) features.push(parsed);
  }
  return features.length > 0 ? { type: "FeatureCollection", features } : null;
}
