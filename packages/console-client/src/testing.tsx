import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createConsoleQueryClient } from "./query.ts";

export type RenderWithRouterOptions = {
  /** The URL the memory history starts at. @default "/" */
  readonly url?: string;
  /** Wraps the node in a `QueryClientProvider` too. */
  readonly queryClient?: QueryClient;
};

/**
 * A memory-history router around `children`, at `url` (default `/`), for a
 * test that renders router links or reads the URL's search outside a route.
 */
export function TestRouter({
  url = "/",
  children,
}: {
  readonly url?: string;
  readonly children?: ReactNode;
}): React.JSX.Element {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  return (
    <RouterContextProvider router={router}>{children}</RouterContextProvider>
  );
}

/**
 * Static markup of a component that renders router links (and, with
 * `queryClient`, reads queries). Lifted from Delivery's `test-router.tsx`.
 */
export function renderWithRouter(
  node: ReactNode,
  options: RenderWithRouterOptions = {},
): string {
  const routed = <TestRouter url={options.url ?? "/"}>{node}</TestRouter>;
  return renderToStaticMarkup(
    options.queryClient === undefined ? (
      routed
    ) : (
      <QueryClientProvider client={options.queryClient}>
        {routed}
      </QueryClientProvider>
    ),
  );
}

/** A query client for tests: the console defaults, but no retries. */
export function createTestQueryClient(): QueryClient {
  return createConsoleQueryClient({
    queries: { retry: false, staleTime: Infinity },
  });
}
