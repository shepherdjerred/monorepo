import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { router } from "./router.tsx";
import { WorkbenchProvider } from "./state/workbench.tsx";
import "./styles/workbench.css";
import { trpcClient, TRPCProvider } from "./trpc.ts";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

const rootEl = document.querySelector("#root");
if (rootEl === null) {
  throw new Error("Missing #root mount element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <LoadingBlockDefaults
          fallback={<div className="loading-sheet">Loading ledger…</div>}
          renderError={(errors) => (
            <div className="error-sheet" role="alert">
              Failed to load data: {Loaded.messageOf(errors[0].error)}
            </div>
          )}
        >
          <WorkbenchProvider>
            <RouterProvider router={router} />
          </WorkbenchProvider>
        </LoadingBlockDefaults>
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
