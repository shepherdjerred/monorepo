/**
 * The experiment list's search parameters, as the host router validates them
 * (`validateSearch`) and the list page reads them. Kept apart from the page so
 * a host's route tree does not load the page's chunk.
 */
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";

export const ExperimentViewSchema = z.enum([
  "all",
  "due",
  "running",
  "drafts",
  "decided",
  "discarded",
]);

/** `?view=` (the status tab) and `?q=` (the search text). */
export const experimentsListSearch = zodSearch({
  view: searchText.pipe(ExperimentViewSchema),
  q: searchText,
});
