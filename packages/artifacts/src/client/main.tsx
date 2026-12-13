import "./zod-config.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles/base.css";
import "./styles/viewers.css";
import "./styles/review.css";
import "./styles/pages.css";
import "./styles/canvas.css";
import "./styles/shell.css";

import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import { BrowserRouter } from "react-router";
import { App } from "./app.tsx";
import { installCommentCursor } from "./lib/pin-shape.ts";
import { queryClient } from "./data/api.ts";

initStaticBrowserErrors({
  dsn: "https://c87b47830d9148cc840deb371d159205@logging.sjer.red/25",
  service: "artifacts",
  hostname: location.hostname,
  allowedHosts: ["artifacts.tailnet-1a49.ts.net"],
  production: String(import.meta.env["PROD"]) === "true",
  release: import.meta.env["VITE_RELEASE"],
});
installCommentCursor();

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Artifacts client is missing #root element");
}

createRoot(root, { onCaughtError: reportCaughtBrowserError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
