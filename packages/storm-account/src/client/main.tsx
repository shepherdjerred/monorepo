import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SettingsPage } from "./settings-page.tsx";
import { TRPCProvider, trpcClient } from "./trpc.ts";
import "./account.css";

initStaticBrowserErrors({
  dsn: "https://a7f3c1e8b4d249068e5a2f9c71b40d63@logging.sjer.red/47",
  service: "storm-account",
  hostname: location.hostname,
  allowedHosts: ["account.ts-mc.net", "storm-account.tailnet-1a49.ts.net"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});

const root = document.querySelector("#root");
if (root === null) throw new Error("Storm Account root is missing");

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

createRoot(root, {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <SettingsPage />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
