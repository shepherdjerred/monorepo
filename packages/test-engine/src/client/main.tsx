import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider, shouldRetryQuery } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

initStaticBrowserErrors({
  dsn: "https://c2d8e4f1a9b7435091f6a3c8d5e27b49@logging.sjer.red/48",
  service: "test-engine",
  hostname: location.hostname,
  allowedHosts: ["tests.tailnet-1a49.ts.net"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});

const queryClient = createConsoleQueryClient({
  queries: { retry: shouldRetryQuery },
});
const trpcClient = createConsoleTRPCClient<AppRouter>({ batch: false });
const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) throw new Error("test-engine page is missing #root");

createRoot(root, {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
