import "./zod-config.ts";
import "./report-errors.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "katex/dist/katex.min.css";
import "./styles/base.css";
import "./styles/viewers.css";
import "./styles/diff.css";
import "./styles/markdown.css";
import "./styles/markdown-blocks.css";
import "./styles/state-forms.css";
import "./styles/review.css";
import "./styles/pages.css";
import "./styles/canvas.css";
import "./styles/shell.css";

import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import { reportCaughtConsoleError } from "@shepherdjerred/console-client/error-reporting";
import {
  attachConsoleRouterAnalytics,
  initConsoleAnalytics,
} from "@shepherdjerred/console-client/telemetry";
import type { AppRouter } from "@shepherdjerred/artifacts/trpc-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createAppRouter } from "./app.tsx";
import { TRPCProvider } from "./data/api.ts";
import { installCommentCursor } from "./lib/pin-shape.ts";

installCommentCursor();

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Artifacts client is missing #root element");
}

initConsoleAnalytics({
  service: "artifacts",
  production: import.meta.env.PROD,
});
const queryClient = createConsoleQueryClient();
const trpcClient = createConsoleTRPCClient<AppRouter>();
const router = createAppRouter();
attachConsoleRouterAnalytics(router);

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
