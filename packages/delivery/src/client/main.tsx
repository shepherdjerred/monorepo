import "./report-errors.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConsoleErrorBoundary } from "@shepherdjerred/console-client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createDeliveryRouter } from "./router.tsx";
import { feed, queryClient } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./shell/theme.ts";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/pipeline.css";
import "./styles/components.css";
import "./styles/overview.css";
import "./styles/environment.css";
import "./styles/deployment.css";

feed.start();
initConsoleAnalytics({ service: "delivery", production: import.meta.env.PROD });
const router = createDeliveryRouter(queryClient, feed);
attachConsoleRouterAnalytics(router);
const root = document.querySelector("#root");
if (root === null) throw new Error("Delivery root element is missing");
createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <ConsoleErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ConsoleErrorBoundary>
  </StrictMode>,
);
