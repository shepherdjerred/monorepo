import "#client/platform/report-errors.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { StandalonePromotion } from "./standalone.tsx";
import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
import "./promotion.css";

const root = document.querySelector("#root");
if (root === null) throw new Error("Missing root element");
const client = createConsoleQueryClient({ queries: { staleTime: 0 } });
createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <StandalonePromotion />
    </QueryClientProvider>
  </StrictMode>,
);
