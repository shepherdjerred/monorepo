import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createErrorsRouter } from "./router.tsx";
import { themeStore } from "./theme.ts";
import { createErrorsTRPCClient, TRPCProvider } from "./trpc.ts";

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Errors client is missing #root element");
}

initConsoleAnalytics({
  service: "errors",
  production: import.meta.env.PROD,
});
const queryClient = createConsoleQueryClient();
const trpcClient = createErrorsTRPCClient();
const router = createErrorsRouter(themeStore);
attachConsoleRouterAnalytics(router);

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
