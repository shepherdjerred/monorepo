import "./report-errors.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createStandaloneExperimentsRouter } from "./standalone-shell.tsx";

initConsoleAnalytics({
  service: "experiments",
  production: import.meta.env.PROD,
});
const queryClient = createConsoleQueryClient();
const router = createStandaloneExperimentsRouter();
attachConsoleRouterAnalytics(router);

const element = document.querySelector("#root");
if (element === null) throw new Error("Missing Experiments root");
createRoot(element, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
