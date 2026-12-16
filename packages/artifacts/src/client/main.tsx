import "./zod-config.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles/base.css";
import "./styles/viewers.css";
import "./styles/review.css";
import "./styles/pages.css";
import "./styles/canvas.css";
import "./styles/shell.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import { createAppRouter } from "./app.tsx";
import { installCommentCursor } from "./lib/pin-shape.ts";
import { queryClient } from "./data/api.ts";

initConsoleBrowserErrors({
  service: "artifacts",
  hostname: location.hostname,
  production: String(import.meta.env["PROD"]) === "true",
  release: import.meta.env["VITE_RELEASE"],
});
installCommentCursor();

const router = createAppRouter();

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Artifacts client is missing #root element");
}

createRoot(root, { onCaughtError: reportCaughtConsoleError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
