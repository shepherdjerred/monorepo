import catalogJson from "./tracks-catalog.json" with { type: "json" };
import { TracksCatalogSchema } from "./tracks-catalog-schema.ts";

export const TRACKS_CATALOG = TracksCatalogSchema.parse(catalogJson);
