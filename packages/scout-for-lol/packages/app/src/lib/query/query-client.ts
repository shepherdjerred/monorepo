import { MutationCache, QueryClient } from "@tanstack/react-query";
import { trackMutationMeta } from "#src/lib/analytics.ts";
import { retryRead } from "#src/lib/query/retry-read.ts";

/**
 * The single QueryClient shared by the React tree (via QueryClientProvider) and
 * the data-router loaders (which prefetch through this same instance so the
 * component observers hydrate from cache). Constructed at module load — never
 * per-render — so the loader and hook layers key against one cache.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: retryRead(1),
      staleTime: 30_000,
    },
  },
  mutationCache: new MutationCache({
    onSuccess: (data, _variables, _context, mutation) => {
      trackMutationMeta(mutation.meta, "success", data);
    },
    onError: (_error, _variables, _context, mutation) => {
      trackMutationMeta(mutation.meta, "error");
    },
  }),
});
