import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { EMBEDDED_DATA_ID } from "@shepherdjerred/orange/shared/embedded.ts";
import { setSsrClock, setSsrTimeZone } from "./time.ts";

/** The key tRPC gives a query. It leaves out an empty input. */
function trpcQueryKey(path: string, input: object, type: string): QueryKey {
  return [
    path.split("."),
    { ...(Object.keys(input).length === 0 ? {} : { input }), type },
  ];
}

function storeAnswer(queryClient: QueryClient, query: unknown): void {
  if (typeof query !== "object" || query === null) return;
  const path: unknown = Reflect.get(query, "path");
  const input: unknown = Reflect.get(query, "input");
  const data: unknown = Reflect.get(query, "data");
  if (typeof path !== "string") return;
  if (typeof input !== "object" || input === null) return;
  if (path === "feeds.chrono") {
    queryClient.setQueryData(trpcQueryKey(path, input, "infinite"), {
      pages: [data],
      pageParams: [null],
    });
    return;
  }
  queryClient.setQueryData(trpcQueryKey(path, input, "query"), data);
}

/** Seeds a QueryClient with server-loaded query answers (used in SSR & client). */
export function seedEmbeddedQueries(
  queryClient: QueryClient,
  queries: readonly unknown[],
): void {
  for (const query of queries) storeAnswer(queryClient, query);
}

/**
 * Stores the answers in the page's HTML as if the browser had asked for them,
 * so the first render already has its list. Also pins the relative-time clock
 * to the server's `renderedAt` timestamp during hydration.
 */
export function readEmbeddedData(queryClient: QueryClient): void {
  const text = document.querySelector(`#${EMBEDDED_DATA_ID}`)?.textContent;
  if (text === undefined) return;
  const parsed: unknown = JSON.parse(text);
  if (Array.isArray(parsed)) {
    seedEmbeddedQueries(queryClient, parsed);
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const renderedAt: unknown = Reflect.get(parsed, "renderedAt");
  if (typeof renderedAt === "number" && Number.isFinite(renderedAt)) {
    setSsrClock(renderedAt);
  }
  const queries: unknown = Reflect.get(parsed, "queries");
  if (Array.isArray(queries)) {
    seedEmbeddedQueries(queryClient, queries);
    const hasChrono = queries.some(
      (q) =>
        typeof q === "object" &&
        q !== null &&
        Reflect.get(q, "path") === "feeds.chrono",
    );
    const timeZone: unknown = Reflect.get(parsed, "timeZone");
    if (hasChrono && typeof timeZone === "string" && timeZone.length > 0) {
      setSsrTimeZone(timeZone);
    }
  }
}
