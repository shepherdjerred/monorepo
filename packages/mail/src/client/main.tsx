import "./report-errors.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";

import { createMailRouter } from "./router.tsx";
import { themeStore } from "./theme.ts";
import { createMailTRPCClient, TRPCProvider } from "./trpc.ts";

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

initConsoleAnalytics({
  service: "mail",
  production: import.meta.env.PROD,
});
const router = createMailRouter(themeStore);
attachConsoleRouterAnalytics(router);
const queryClient = createConsoleQueryClient();
const trpcClient = createMailTRPCClient();

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
