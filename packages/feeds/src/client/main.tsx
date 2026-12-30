import "./report-errors.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import { createFeedsTRPCClient, TRPCProvider } from "./api.ts";
import { createFeedsRouter } from "./router.tsx";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

const queryClient = createConsoleQueryClient({
  queries: {
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  },
});

// Feeds kept the preference under its own key before the shared one.
migrateLegacyThemeInBrowser("feeds-theme");
initConsoleAnalytics({
  service: "feeds",
  production: import.meta.env.PROD,
});
const theme = createThemeStore();
const trpcClient = createFeedsTRPCClient();
const router = createFeedsRouter(theme);
attachConsoleRouterAnalytics(router);

const root = document.querySelector("#root");
if (root === null) throw new Error("feeds page is missing #root");

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
