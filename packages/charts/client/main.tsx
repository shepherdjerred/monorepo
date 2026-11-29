import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@shepherdjerred/console-ui/styles/index.css";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { App } from "./app.tsx";
import "./styles.css";

migrateLegacyThemeInBrowser("charts-theme");
const theme = createThemeStore();
const queryClient = new QueryClient();

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App theme={theme} />
    </QueryClientProvider>
  </StrictMode>,
);
