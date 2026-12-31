import { z } from "zod";

/**
 * Stats addresses hold plain text: `?q=123` is the text "123", as the API and
 * the current site read it. TanStack Router's default would JSON-decode it.
 */
export function parseSearch(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search));
}

const SearchValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value !== undefined)
      params.set(key, String(SearchValueSchema.parse(value)));
  }
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}
