import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import { createFlagsData } from "./api.ts";
import { createFlagsAppRouter } from "./app.tsx";
import { TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

initConsoleBrowserErrors({
  service: "flags",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const { queryClient, trpcClient } = createFlagsData();

// Flags kept the preference under its own key before the shared one.
migrateLegacyThemeInBrowser("flags-theme");
const theme = createThemeStore();
const router = createFlagsAppRouter(theme);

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
