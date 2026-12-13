import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";

import { createMailRouter } from "./router.tsx";
import { themeStore } from "./theme.ts";
import { createMailTRPCClient, TRPCProvider } from "./trpc.ts";

initConsoleBrowserErrors({
  service: "mail",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

const queryClient = createConsoleQueryClient();
const trpcClient = createMailTRPCClient();
const router = createMailRouter(themeStore);

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
