import updatesData from "#updates-json" with { type: "json" };
import { UpdatesCatalogSchema } from "./schema.ts";

export const shippedUpdatesCatalog = UpdatesCatalogSchema.parse(updatesData);

export {
  latestFreshReleaseForReddit,
  pacificDate,
  releasesSinceDate,
} from "./schema.ts";
export { renderRedditRecentUpdates } from "./render.ts";
