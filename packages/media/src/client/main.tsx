// First, before the application: this stylesheet declares the cascade layer
// order, which the browser fixes at the first `@layer` it meets. Feature
// stylesheets arrive through the routes and must come after it (CSS has no JS
// execution, so report-errors still runs as the first JS module).
import "./styles/index.css";
// First JS module, before any application module loads, so boot failures are reported.
import "./startup/report-errors.ts";
// Next, before any module that builds a schema.
import "./startup/zod.ts";
import { reportCaughtBrowserError } from "@shepherdjerred/bugsink-config/browser";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./api.ts";
import { routes } from "./shell/routes.tsx";
import { initializeTheme } from "./shell/theme.ts";
import { withTitleTransitions } from "./ui/motion/title-transition.ts";

// Before the first render, so a pinned theme is never painted wrong. This
// module is the page's only script: there is no inline one to do it earlier.
initializeTheme();

const router = withTitleTransitions(createBrowserRouter(routes));

const root = document.querySelector("#root");
if (root === null) throw new Error("Application root is missing");
createRoot(root, { onCaughtError: reportCaughtBrowserError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
