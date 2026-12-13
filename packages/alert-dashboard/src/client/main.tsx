import { State } from "@shepherdjerred/console-ui";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";

import { registry } from "./modules.ts";
import { RegistryProvider } from "./platform/registry.tsx";
import { createHubRouter } from "./router.tsx";
import { trpcClient, TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

initConsoleBrowserErrors({
  service: "hub",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 15_000 } },
});
const router = createHubRouter();
const root = document.querySelector("#root");
if (root === null) throw new Error("Missing #root element");
// Resolve the first route before the first render, so the shell and the page
// arrive in one commit (a reader can Tab to the skip link as soon as the page
// has loaded) instead of after an empty frame.
async function start(element: Element): Promise<void> {
  await router.load();
  createRoot(element, { onCaughtError: reportCaughtConsoleError }).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
          <LoadingBlockDefaults
            fallback={<State kind="loading">Loading…</State>}
            renderError={() => (
              <State kind="error">Something went wrong.</State>
            )}
          >
            <RegistryProvider registry={registry}>
              <RouterProvider router={router} />
            </RegistryProvider>
          </LoadingBlockDefaults>
        </TRPCProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
void start(root);
