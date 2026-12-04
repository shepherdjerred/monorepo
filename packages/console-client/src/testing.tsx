import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  RouterContextProvider,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  type AnyRouter,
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
 * Static markup of a component that renders router links (and, with
 * `queryClient`, reads queries). Lifted from Delivery's `test-router.tsx`.
 */
export function renderWithRouter(
  node: ReactNode,
  options: RenderWithRouterOptions = {},
): string {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: [options.url ?? "/"] }),
  });
  const routed = (
    <RouterContextProvider router={router}>{node}</RouterContextProvider>
  );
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

export type MountedRouter = {
  /** The element the app rendered into, attached to `document.body`. */
  readonly container: HTMLElement;
  readonly unmount: () => void;
};

/**
 * Renders a whole app's router into the DOM (a jsdom test environment) and
 * waits for its first navigation, so route components, search validation and
 * not-found handling run as in the browser. `wrap` adds the app's providers
 * (query client, tRPC). Set `IS_REACT_ACT_ENVIRONMENT` first.
 */
export async function mountRouter(
  router: AnyRouter,
  wrap: (app: ReactNode) => ReactNode = (app) => app,
): Promise<MountedRouter> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(wrap(<RouterProvider router={router} />));
    await router.load();
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

/** A query client for tests: the console defaults, but no retries. */
export function createTestQueryClient(): QueryClient {
  return createConsoleQueryClient({
    queries: { retry: false, staleTime: Infinity },
  });
}
