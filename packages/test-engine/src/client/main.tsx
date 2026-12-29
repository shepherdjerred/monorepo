import "./report-errors.ts";
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider, shouldRetryQuery } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

const queryClient = createConsoleQueryClient({
  queries: { retry: shouldRetryQuery },
});
const trpcClient = createConsoleTRPCClient<AppRouter>({ batch: false });
const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) throw new Error("test-engine page is missing #root");

createRoot(root, {
  onCaughtError: reportCaughtConsoleError,
}).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
