import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/support/router";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./inbox.css";

initStaticBrowserErrors({
  dsn: "https://132bc1a97f86ed47f37e7f4a59711515@logging.sjer.red/54",
  service: "support",
  hostname: location.hostname,
  allowedHosts: ["support.tailnet-1a49.ts.net"],
  production: String(import.meta.env.PROD) === "true",
  release: import.meta.env["VITE_RELEASE"],
});

const queryClient = createConsoleQueryClient();
const trpcClient = createConsoleTRPCClient<AppRouter>({ url: "/trpc" });
const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) throw new Error("support page is missing #root");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
