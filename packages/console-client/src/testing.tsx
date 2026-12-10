import { act, type ComponentType, type ReactNode } from "react";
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

/**
 * A `mountRouter` wrapper with a console's data providers: TanStack Query and
 * the app's tRPC context (`TRPCProvider` from `createConsoleTRPCReact`).
 */
export function withTRPCProviders<TClient>(options: {
  readonly queryClient: QueryClient;
  readonly trpcClient: TClient;
  readonly TRPCProvider: ComponentType<{
    readonly queryClient: QueryClient;
    readonly trpcClient: TClient;
    readonly children: ReactNode;
  }>;
}): (app: ReactNode) => ReactNode {
  const { queryClient, trpcClient, TRPCProvider } = options;
  return (app) => (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        {app}
      </TRPCProvider>
    </QueryClientProvider>
  );
}

/** A query client for tests: the console defaults, but no retries. */
export function createTestQueryClient(): QueryClient {
  return createConsoleQueryClient({
    queries: { retry: false, staleTime: Infinity },
  });
}
