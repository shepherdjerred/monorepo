/**
 * The incident lists' search parameters, as the Hub route validates them
 * (`validateSearch`) and the list page reads them. A value that does not
 * parse is dropped, so the view's own filter applies. Kept apart from the
 * list page so the route tree does not load the page's chunk.
 */
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";
import {
  IncidentKindSchema,
  IncidentSystemSchema,
  ListIncidentsInputSchema,
} from "#shared/contract.ts";

/**
 * The `kind` search param for "All kinds". It is explicit rather than an
 * absent param, so it can clear a preset's kind (Maintenance) as well.
 */
export const ALL_KINDS = "all";

const StateParamSchema = ListIncidentsInputSchema.shape.state.unwrap();

/** `?kind=`, `?state=` and `?system=` over a list view's preset filter. */
export const incidentListSearch = zodSearch({
  kind: searchText.pipe(z.union([IncidentKindSchema, z.literal(ALL_KINDS)])),
  state: searchText.pipe(StateParamSchema),
  system: searchText.pipe(IncidentSystemSchema),
});
