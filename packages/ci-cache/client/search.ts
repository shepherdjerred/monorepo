import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";
import { NamespaceFilterSchema, type NamespaceFilter } from "./types.ts";

/**
 * The cache route's search: the namespace scope (`ns`), the filter text (`q`)
 * and demo data (`fixture=demo`). Every key is optional; a value that fails
 * its schema (an unknown namespace, say) is dropped, so the page falls back
 * to its default for that key.
 */
export const validateCacheSearch = zodSearch({
  ns: NamespaceFilterSchema,
  q: searchText,
  fixture: z.literal("demo"),
});
export type CacheSearch = ReturnType<typeof validateCacheSearch>;

/**
 * The search the URL keeps while the page is open: the fixture, the scope
 * unless it is the overview, and the query unless it is blank.
 */
export function cacheSearchFor(input: {
  readonly selected: NamespaceFilter;
  readonly query: string;
  readonly fixture: CacheSearch["fixture"];
}): CacheSearch {
  return {
    ...(input.fixture === undefined ? {} : { fixture: input.fixture }),
    ...(input.selected === "overview" ? {} : { ns: input.selected }),
    ...(input.query.trim() === "" ? {} : { q: input.query }),
  };
}
