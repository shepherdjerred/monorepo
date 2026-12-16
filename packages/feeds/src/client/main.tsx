import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import { createFeedsTRPCClient, TRPCProvider } from "./api.ts";
import { createFeedsRouter } from "./router.tsx";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

initStaticBrowserErrors({
  dsn: "https://3acbef2bbdad474e83425a05b0a7033f@logging.sjer.red/41",
  service: "feeds",
  hostname: location.hostname,
  allowedHosts: ["feeds.tailnet-1a49.ts.net"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});

const queryClient = createConsoleQueryClient({
  queries: {
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  },
});

// Feeds kept the preference under its own key before the shared one.
migrateLegacyThemeInBrowser("feeds-theme");
const theme = createThemeStore();
const trpcClient = createFeedsTRPCClient();
const router = createFeedsRouter(theme);

const root = document.querySelector("#root");
if (root === null) throw new Error("feeds page is missing #root");

createRoot(root, { onCaughtError: reportCaughtBrowserError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
