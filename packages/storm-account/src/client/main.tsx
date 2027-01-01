import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportCaughtBrowserError } from "@shepherdjerred/errors-config/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startBrowserErrors } from "#account/web/browser-errors.ts";
import { SettingsPage } from "./settings-page.tsx";
import { TRPCProvider, trpcClient } from "#account/web/trpc.ts";
import "./account.css";

startBrowserErrors();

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
