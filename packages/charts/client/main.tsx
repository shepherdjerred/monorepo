import "./report-errors.ts";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createChartsRouter } from "./router.tsx";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

migrateLegacyThemeInBrowser("charts-theme");
initConsoleAnalytics({
  service: "charts",
  production: import.meta.env.PROD,
});
const theme = createThemeStore();
const queryClient = createConsoleQueryClient();
const router = createChartsRouter(theme);
attachConsoleRouterAnalytics(router);

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
