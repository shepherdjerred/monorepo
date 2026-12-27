import {
  hashKey,
  MutationCache,
  type Query,
  QueryCache,
  QueryClient,
  type DefaultOptions,
} from "@tanstack/react-query";
import { createFailedRequestReporter } from "@shepherdjerred/bugsink-config/browser-failures";

/**
 * The one set of query defaults every console uses (Hub's, before the kit):
 *
 * - `retry: 1` — a blip is retried once; a real outage shows its error at once.
 * - `staleTime: 15_000` — navigating back within 15s reuses data instead of
 *   refetching; live consoles push changes through subscriptions anyway.
 * - `refetchOnWindowFocus: true` — returning to the tab refreshes stale data.
 */
export const CONSOLE_QUERY_DEFAULTS = {
  queries: { retry: 1, staleTime: 15_000, refetchOnWindowFocus: true },
} as const satisfies DefaultOptions;

type OnQueryError = (
  error: Error,
  query: Query<unknown, unknown, unknown>,
) => void;

/** Requests that fail after their retries are reported to Errors. */
export function createConsoleQueryClient(
  overrides: DefaultOptions = {},
  onQueryError?: OnQueryError,
): QueryClient {
  const report = createFailedRequestReporter();
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        report(error, { kind: "query", key: query.queryHash });
        onQueryError?.(error, query);
      },
    }),
    mutationCache: new MutationCache({
      onError: (error, _variables, _result, mutation) => {
        const { mutationKey } = mutation.options;
        report(error, {
          kind: "mutation",
          key: mutationKey === undefined ? error.message : hashKey(mutationKey),
        });
      },
    }),
    defaultOptions: {
      ...overrides,
      queries: { ...CONSOLE_QUERY_DEFAULTS.queries, ...overrides.queries },
    },
  });
}
