import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SettingsPage } from "./settings-page.tsx";
import { TRPCProvider, trpcClient } from "./trpc.ts";
import "./account.css";

const root = document.querySelector("#root");
if (root === null) throw new Error("Storm Account root is missing");

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <SettingsPage />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
