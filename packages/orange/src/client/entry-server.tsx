import { renderToString } from "react-dom/server";
import { createMemoryHistory } from "@tanstack/react-router";
import type { EmbeddedQuery } from "@shepherdjerred/orange/shared/embedded.ts";
import { HnApp } from "./app.tsx";
import { seedEmbeddedQueries } from "./lib/embedded-data.ts";
import { setSsrClock, setSsrTimeZone } from "./lib/time.ts";
import { createHnQueryClient, createHnTrpcClient } from "./lib/trpc.ts";
import { createHnRouter } from "./router.tsx";

/**
 * Renders an Orange route to HTML on the server using the already-loaded
 * embedded tRPC queries. Never issues network requests.
 */
export async function renderOrangeRoute(input: {
  readonly url: string;
  readonly queries: readonly EmbeddedQuery[];
  readonly renderedAt: number;
  readonly timeZone?: string | undefined;
}): Promise<string> {
  const queryClient = createHnQueryClient();
  queryClient.setDefaultOptions({
    queries: {
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
      retry: false,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
    },
  });
  seedEmbeddedQueries(queryClient, input.queries);
  const trpcClient = createHnTrpcClient("http://127.0.0.1/trpc");
  const history = createMemoryHistory({ initialEntries: [input.url] });
  const router = createHnRouter({
    queryClient,
    trpcClient,
    history,
    ssr: true,
  });
  await router.load();
  setSsrClock(input.renderedAt);
  setSsrTimeZone(input.timeZone ?? "UTC");
  try {
    return renderToString(
      <HnApp services={{ queryClient, trpcClient, router }} />,
    );
  } finally {
    setSsrClock(undefined);
    setSsrTimeZone(undefined);
  }
}
