import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import "@shepherdjerred/console-ui/styles/index.css";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { createChartsRouter } from "./router.tsx";
import "./styles.css";

migrateLegacyThemeInBrowser("charts-theme");
const theme = createThemeStore();
const queryClient = createConsoleQueryClient();
const router = createChartsRouter(theme);

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
