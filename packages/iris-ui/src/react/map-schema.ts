import { z } from "zod";

const LatSchema = z.number().min(-90).max(90);
const LngSchema = z.number().min(-180).max(180);
export const LatLngSchema = z.tuple([LatSchema, LngSchema]);

export const MapMarkerSchema = z.object({
  lat: LatSchema,
  lng: LngSchema,
  label: z.string().min(1),
  description: z.string().optional(),
  color: z.string().optional(),
  badge: z.string().max(4).optional(),
});

export const MapRouteSchema = z.object({
  label: z.string().optional(),
  points: z.array(LatLngSchema).min(2),
  color: z.string().optional(),
  dashed: z.boolean().optional(),
});

export const MapCircleSchema = z.object({
  lat: LatSchema,
  lng: LngSchema,
  radiusMeters: z.number().positive().max(20_000_000),
  label: z.string().optional(),
  color: z.string().optional(),
});

export const MapPolygonSchema = z.object({
  label: z.string().optional(),
  points: z.array(LatLngSchema).min(3),
  color: z.string().optional(),
});

export const GeoJsonObjectSchema = z
  .object({
    type: z.enum([
      "FeatureCollection",
      "Feature",
      "Point",
      "MultiPoint",
      "LineString",
      "MultiLineString",
      "Polygon",
      "MultiPolygon",
      "GeometryCollection",
    ]),
  })
  .catchall(z.unknown());

export const MapSpecSchema = z.object({
  title: z.string().optional(),
  height: z.number().min(200).max(560).optional(),
  center: LatLngSchema.optional(),
  zoom: z.number().min(1).max(19).optional(),
  markers: z.array(MapMarkerSchema).optional(),
  routes: z.array(MapRouteSchema).optional(),
  circles: z.array(MapCircleSchema).optional(),
  polygons: z.array(MapPolygonSchema).optional(),
  geojson: GeoJsonObjectSchema.optional(),
});

export type MapMarkerSpec = z.infer<typeof MapMarkerSchema>;
export type MapSpec = z.infer<typeof MapSpecSchema>;

const PlainRecordSchema = z.record(z.string(), z.unknown());

type MapSpecParseResult =
  | { readonly ok: true; readonly spec: MapSpec }
  | { readonly ok: false; readonly error: string };

function parseJsonRecord(
  trimmed: string,
):
  | { readonly ok: true; readonly record: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  try {
    const rawJson: unknown = JSON.parse(trimmed);
    const recResult = PlainRecordSchema.safeParse(rawJson);
    if (!recResult.success) {
      return { ok: false, error: "Map spec must be a JSON object." };
    }
    return { ok: true, record: recResult.data };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Map JSON syntax error: ${error.message}`
          : "Invalid JSON in map block.",
    };
  }
}

function tryWrapGeoJson(
  parsed: Record<string, unknown>,
  preferGeoJson: boolean,
): MapSpec | null {
  const geoResult = GeoJsonObjectSchema.safeParse(parsed);
  if (!geoResult.success) return null;
  if (!preferGeoJson && parsed["markers"] !== undefined) return null;
  const name =
    typeof parsed["name"] === "string" && parsed["name"] !== ""
      ? parsed["name"]
      : undefined;
  return {
    ...(name === undefined ? {} : { title: name }),
    geojson: geoResult.data,
  };
}

export function parseMapSpecInput(
  raw: string,
  preferGeoJson = false,
): MapSpecParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, error: "Empty map specification." };
  }
  const json = parseJsonRecord(trimmed);
  if (!json.ok) return json;

  const geoSpec = tryWrapGeoJson(json.record, preferGeoJson);
  if (geoSpec !== null) return { ok: true, spec: geoSpec };

  const validated = MapSpecSchema.safeParse(json.record);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const where = issue?.path.join(".") ?? "spec";
    return {
      ok: false,
      error: `Invalid map spec (${where}): ${issue?.message ?? "schema mismatch"}`,
    };
  }
  return { ok: true, spec: validated.data };
}

export function buildAppleMapsUrl(
  lat: number,
  lng: number,
  label?: string,
): string {
  const params = new URLSearchParams({
    ll: `${lat.toFixed(6)},${lng.toFixed(6)}`,
  });
  if (label !== undefined && label.trim() !== "") {
    params.set("q", label.trim());
  }
  return `https://maps.apple.com/?${params.toString()}`;
}
