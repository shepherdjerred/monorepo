import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@shepherdjerred/console-ui/styles/index.css";
import {
  createThemeStore,
  migrateLegacyThemeInBrowser,
} from "@shepherdjerred/console-ui";
import { App } from "./app.tsx";
import "./styles.css";

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root mount element");
}

migrateLegacyThemeInBrowser("ci-cache-theme");
const theme = createThemeStore();

createRoot(root).render(
  <StrictMode>
    <App theme={theme} />
  </StrictMode>,
);
