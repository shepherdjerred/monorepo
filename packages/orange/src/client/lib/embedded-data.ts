import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { EMBEDDED_DATA_ID } from "@shepherdjerred/orange/shared/embedded.ts";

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

/**
 * Stores the answers in the page's HTML as if the browser had asked for them,
 * so the first render already has its list.
 */
export function readEmbeddedData(queryClient: QueryClient): void {
  const text = document.querySelector(`#${EMBEDDED_DATA_ID}`)?.textContent;
  if (text === undefined) return;
  const queries: unknown = JSON.parse(text);
  if (!Array.isArray(queries)) return;
  for (const query of queries) storeAnswer(queryClient, query);
}
