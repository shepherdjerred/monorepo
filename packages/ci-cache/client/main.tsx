import "./report-errors.ts";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createCacheRouter } from "./router.tsx";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

migrateLegacyThemeInBrowser("ci-cache-theme");
initConsoleAnalytics({
  service: "ci-cache",
  production: import.meta.env.PROD,
});
const theme = createThemeStore();
const queryClient = createConsoleQueryClient();
const router = createCacheRouter(theme);
attachConsoleRouterAnalytics(router);

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
