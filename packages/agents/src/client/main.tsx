import { State } from "@shepherdjerred/console-ui";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import type { AppRouter } from "@shepherdjerred/agents/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/agents.css";

initConsoleBrowserErrors({
  service: "agents",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 10_000,
    },
  },
});
const trpcClient = createTRPCClient<AppRouter>({
  links: [httpBatchLink({ url: "/trpc" })],
});
const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) throw new Error("agents page is missing #root");

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <LoadingBlockDefaults
          fallback={<State kind="loading">Loading…</State>}
          renderError={() => <State kind="error">Something went wrong.</State>}
        >
          <RouterProvider router={router} />
        </LoadingBlockDefaults>
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
