import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { registry } from "#client/modules.ts";
import { RegistryProvider } from "#client/platform/registry.tsx";
import { createHubRouter } from "#client/router.tsx";
import { trpcClient, TRPCProvider } from "#client/trpc.ts";

/** Installs the browser globals Hub's shell expects inside jsdom tests. */
export function installHubJsdomGlobals(): void {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no ResizeObserver; the gallery's overflow-aware pieces ask for one.
  Reflect.set(
    globalThis,
    "ResizeObserver",
    class {
      observe(): void {
        // Sizes never change in a test.
      }
      unobserve(): void {
        // Nothing observed.
      }
      disconnect(): void {
        // Nothing observed.
      }
    },
  );
  // The shell subscribes to live changes; nothing answers in a test.
  Reflect.set(
    globalThis,
    "EventSource",
    class {
      close(): void {
        // Nothing to close.
      }
      addEventListener(): void {
        // No events arrive.
      }
    },
  );
}

/** Creates a Hub test harness with automatic unmount tracking for `afterEach`. */
export function createHubMountHarness() {
  const unmounts: (() => void)[] = [];

  async function mount(
    url: string,
    seed?: (queryClient: ReturnType<typeof createTestQueryClient>) => void,
  ) {
    const queryClient = createTestQueryClient();
    seed?.(queryClient);
    const router = createHubRouter(
      createMemoryHistory({ initialEntries: [url] }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      await router.load();
      root.render(
        <QueryClientProvider client={queryClient}>
          <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
            <RegistryProvider registry={registry}>
              <RouterProvider router={router} />
            </RegistryProvider>
          </TRPCProvider>
        </QueryClientProvider>,
      );
    });
    unmounts.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });
    return { router, container };
  }

  function cleanup(): void {
    for (const unmount of unmounts.splice(0)) unmount();
  }

  return { mount, cleanup };
}
