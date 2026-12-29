import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";
import {
  EntryViewTabSchema,
  NamespaceFilterSchema,
  type EntryViewTab,
  type NamespaceFilter,
} from "./types.ts";

/**
 * The cache route's search: the namespace scope (`ns`), the filter text (`q`),
 * the blob view tab (`tab`), and demo data (`fixture=demo`). Every key is
 * optional; a value that fails its schema (an unknown namespace, say) is
 * dropped, so the page falls back to its default for that key.
 */
export const validateCacheSearch = zodSearch({
  ns: NamespaceFilterSchema,
  q: searchText,
  tab: EntryViewTabSchema,
  fixture: z.literal("demo"),
});
export type CacheSearch = ReturnType<typeof validateCacheSearch>;

/**
 * The search the URL keeps while the page is open: the fixture, the scope
 * unless it is the overview, the query unless it is blank, and the blob tab
 * unless it is the default (`largest`).
 */
export function cacheSearchFor(input: {
  readonly selected: NamespaceFilter;
  readonly query: string;
  readonly tab?: EntryViewTab | undefined;
  readonly fixture: CacheSearch["fixture"];
}): CacheSearch {
  return {
    ...(input.fixture === undefined ? {} : { fixture: input.fixture }),
    ...(input.selected === "overview" ? {} : { ns: input.selected }),
    ...(input.query.trim() === "" ? {} : { q: input.query }),
    ...(input.tab === undefined || input.tab === "largest"
      ? {}
      : { tab: input.tab }),
  };
}
