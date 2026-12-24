/**
 * Mounts the real LLM Console routes against Hub's own `/api/llm` routes and
 * the fixture gateway, all inside the test page. A test file must replace the
 * two server-only packages with `vi.mock` before it imports this.
 */
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
// The routes load these on demand. Loading them here keeps the time Vite needs
// to compile a page out of the first test that opens it.
import "#modules/llm/overview-page.tsx";
import "#modules/llm/policies-page.tsx";
import "#modules/llm/spend-page.tsx";
import "#modules/llm/traces-page.tsx";

import { State } from "@shepherdjerred/console-ui";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { Hono } from "hono";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

import { createLlmRoutes } from "#modules/llm/client.tsx";
import { createFixtureLlmServerModule } from "#modules/llm/fixtures.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

export type RecordedCall = {
  readonly method: string;
  /** The path after `/api/llm`, with its query. */
  readonly path: string;
  readonly body: string | null;
};

export type ConsoleOptions = {
  /** Answers a call instead of the fixture gateway; null passes it on. */
  readonly intercept?: (call: RecordedCall) => Response | null;
};

const PREFIX = "/api/llm";

export async function mountLlmConsole(
  path: string,
  options: ConsoleOptions = {},
) {
  const calls: RecordedCall[] = [];
  const routes = new Hono();
  createFixtureLlmServerModule().register(routes);
  const app = new Hono().route(PREFIX, routes);

  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const call: RecordedCall = {
        method: request.method,
        path: `${url.pathname.slice(PREFIX.length)}${url.search}`,
        body: request.method === "GET" ? null : await request.clone().text(),
      };
      calls.push(call);
      return options.intercept?.(call) ?? app.fetch(request);
    });

  const rootRoute = createRootRoute({
    component: () => (
      <div className="ui-panel">
        <div className="app-content">
          <Outlet />
        </div>
      </div>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([...createLlmRoutes(() => rootRoute)]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <LoadingBlockDefaults
          fallback={<State kind="loading">Loading…</State>}
          renderError={() => <State kind="error">Failed</State>}
        >
          <RouterProvider router={router} />
        </LoadingBlockDefaults>
      </QueryClientProvider>,
    );
    return Promise.resolve();
  });

  return {
    container,
    calls,
    location: () => router.state.location.href,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      queryClient.clear();
      container.remove();
      fetchMock.mockRestore();
    },
  };
}
