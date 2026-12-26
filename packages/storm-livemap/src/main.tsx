import "./report-errors.ts";
import "@shepherdjerred/storm-theme/browser";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "#src/app.tsx";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/styles/concept-c.css";

const container = document.querySelector("#app");
if (container === null) {
  throw new Error("storm-livemap page is missing #app mount container");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
