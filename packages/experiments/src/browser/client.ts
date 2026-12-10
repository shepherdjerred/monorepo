/**
 * The typed tRPC client for the Experiments API, and the TanStack Query
 * bindings built on it. `api` is the API's base path: the standalone service
 * serves it at `EXPERIMENTS_API_PATH`, Hub proxies it at `/api/experiments`,
 * and the tRPC endpoint is `<api>/trpc` in both.
 */
import { createConsoleTRPCClient } from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/experiments/trpc-contract";
import type { QueryClient } from "@tanstack/react-query";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";

export type ExperimentsClient = ReturnType<
  typeof createConsoleTRPCClient<AppRouter>
>;
export type ExperimentsTRPC = ReturnType<
  typeof createTRPCOptionsProxy<AppRouter>
>;

export type ExperimentsApi = {
  readonly api: string;
  readonly client: ExperimentsClient;
  readonly trpc: ExperimentsTRPC;
};

export function experimentsClient(api: string): ExperimentsClient {
  return createConsoleTRPCClient<AppRouter>({ url: `${api}/trpc` });
}

const apis = new WeakMap<QueryClient, Map<string, ExperimentsApi>>();

/** One client and one set of query bindings per query client and endpoint. */
export function experimentsApi(
  queryClient: QueryClient,
  api: string,
): ExperimentsApi {
  let endpoints = apis.get(queryClient);
  if (endpoints === undefined) {
    endpoints = new Map();
    apis.set(queryClient, endpoints);
  }
  let existing = endpoints.get(api);
  if (existing === undefined) {
    const client = experimentsClient(api);
    existing = {
      api,
      client,
      trpc: createTRPCOptionsProxy<AppRouter>({ client, queryClient }),
    };
    endpoints.set(api, existing);
  }
  return existing;
}
