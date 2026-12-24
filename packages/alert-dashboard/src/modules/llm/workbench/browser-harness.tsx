/**
 * Mounts the real LLM Console routes against Hub's own `/api/llm` routes and
 * the fixture gateway, all inside the test page. A test file must replace the
 * two server-only packages with `vi.mock` before it imports this.
 */
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
// The routes load these on demand. Loading them here keeps the time Vite needs
// to compile a page out of the first test that opens it.
import "#modules/llm/fleet/fleet-page.tsx";
import "#modules/llm/models/models-page.tsx";
import "#modules/llm/overview-page.tsx";
import "#modules/llm/policies-page.tsx";
import "#modules/llm/spend-page.tsx";
import "#modules/llm/traces-page.tsx";

import { State } from "@shepherdjerred/console-ui";
import {
  setViewport,
  VIEWPORTS,
} from "@shepherdjerred/console-ui/testing/browser.ts";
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
import { afterEach, beforeEach, vi } from "vitest";

import { createLlmRoutes } from "#modules/llm/client.tsx";
import { createFixtureLlmServerModule } from "#modules/llm/fixtures.ts";
import { fixedClock, systemClock } from "#shared/time";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";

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

/** Hub's ops procedures, in tRPC's batch form. Charts get no points. */
function answerOps(url: URL): Response {
  const now = systemClock.now().toString();
  const results = url.pathname.split("/").at(-1)?.split(",") ?? [];
  return Response.json(
    results.map((procedure) => ({
      result: {
        data:
          procedure === "ops.snapshot"
            ? {
                ...fixtureOpsIngest(now).snapshot,
                stale: false,
                ageMs: 0,
                receivedAt: now,
                newSignalIds: [],
              }
            : {
                preset: "ai-quota",
                range: "7d",
                title: "Chart",
                unit: "count",
                stepSeconds: 3600,
                start: 0,
                end: 3600,
                series: [],
              },
      },
    })),
  );
}

async function mountLlmConsole(path: string, options: ConsoleOptions = {}) {
  const calls: RecordedCall[] = [];
  const routes = new Hono();
  createFixtureLlmServerModule().register(routes);
  const app = new Hono().route(PREFIX, routes);

  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname.startsWith("/trpc/")) return answerOps(url);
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
    /** Everything that Query holds, to prove what it must not hold. */
    cached: () =>
      JSON.stringify([
        queryClient
          .getQueryCache()
          .getAll()
          .map(({ queryKey, state }) => [queryKey, state.data]),
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ state }) => [state.variables, state.data]),
      ]),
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

export const TEST_NOW = "2026-12-16T18:00:00Z";

/** Call once per test file: a fixed clock, a desktop, and unmounting after. */
export function setupConsoleTests(): typeof mountLlmConsole {
  const cleanups: (() => void)[] = [];
  beforeEach(async () => {
    vi.setSystemTime(fixedClock(TEST_NOW).now().epochMilliseconds);
    localStorage.clear();
    await setViewport(VIEWPORTS.desktop);
  });
  afterEach(() => {
    for (const unmount of cleanups.splice(0)) unmount();
    vi.useRealTimers();
  });
  return async (path, options) => {
    const mounted = await mountLlmConsole(path, options);
    cleanups.push(mounted.unmount);
    return mounted;
  };
}
