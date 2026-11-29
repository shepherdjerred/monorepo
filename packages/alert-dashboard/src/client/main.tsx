import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import { App } from "./app.tsx";
import { trpcClient, TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 15_000 } },
});
const root = document.querySelector("#root");
if (root === null) throw new Error("Missing #root element");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <LoadingBlockDefaults
          fallback={
            <div className="loading-state" role="status">
              Loading…
            </div>
          }
          renderError={() => (
            <div className="error-state" role="alert">
              Something went wrong.
            </div>
          )}
        >
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </LoadingBlockDefaults>
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
