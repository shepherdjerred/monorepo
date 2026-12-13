import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import "@shepherdjerred/console-ui/styles/index.css";
import { createThemeStore } from "@shepherdjerred/console-ui";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import { createAppRouter } from "./routes.tsx";
import { createAnalyticsTRPCClient, TRPCProvider } from "./trpc.ts";
import "./styles.css";

initConsoleBrowserErrors({
  service: "analytics",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const root = document.querySelector("#root");
if (root === null) {
  throw new Error("analytics page is missing #root");
}

const theme = createThemeStore();
const queryClient = createConsoleQueryClient();
const trpcClient = createAnalyticsTRPCClient();
const router = createAppRouter(undefined, theme);

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
