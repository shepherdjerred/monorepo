import "./report-errors.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { createRoot } from "react-dom/client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import { connectFlagsLiveUpdates, createFlagsData } from "./api.ts";
import { createFlagsAppRouter } from "./app.tsx";
import { TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

initConsoleAnalytics({
  service: "flags",
  production: import.meta.env.PROD,
});
const { queryClient, trpcClient } = createFlagsData();
connectFlagsLiveUpdates(queryClient, trpcClient);

// Flags kept the preference under its own key before the shared one.
migrateLegacyThemeInBrowser("flags-theme");
const theme = createThemeStore();
const router = createFlagsAppRouter(theme);
attachConsoleRouterAnalytics(router);

const root = document.querySelector("#root");
if (root === null) throw new Error("flags page is missing #root");

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
