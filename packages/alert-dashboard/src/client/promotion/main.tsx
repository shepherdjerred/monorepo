import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StandalonePromotion } from "./standalone.tsx";
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
import "./promotion.css";

initConsoleBrowserErrors({
  service: "hub",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const root = document.querySelector("#root");
if (root === null) throw new Error("Missing root element");
const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <StandalonePromotion />
    </QueryClientProvider>
  </StrictMode>,
);
