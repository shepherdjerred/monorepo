import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/views.css";
import "./styles/filters.css";
import "./styles/comments.css";
import { HnApp } from "./app.tsx";
import { startAppEvents } from "./lib/app-events.ts";
import {
  reportCaughtError,
  startErrorReporting,
} from "./lib/browser-errors.ts";
import { readEmbeddedData } from "./lib/embedded-data.ts";
import { createHnQueryClient, createHnTrpcClient } from "./lib/trpc.ts";
import { createHnRouter } from "./router.tsx";

startErrorReporting();

// After a deploy, an open tab asks for page scripts that no longer exist.
globalThis.addEventListener("vite:preloadError", () => {
  const drafts = [...document.querySelectorAll("textarea")];
  // Failing this early means that reloading has not helped.
  if (performance.now() < 10_000) return;
  if (drafts.every(({ value }) => value === "")) location.reload();
});

const rootElement = document.querySelector("#root");
if (rootElement === null) {
  throw new Error("Missing #root mount element");
}

const queryClient = createHnQueryClient();
const trpcClient = createHnTrpcClient();
const services = {
  queryClient,
  trpcClient,
  router: createHnRouter({ queryClient, trpcClient }),
};
startAppEvents(services);
readEmbeddedData(queryClient);

createRoot(rootElement, {
  onCaughtError: reportCaughtError,
}).render(
  <StrictMode>
    <HnApp services={services} />
  </StrictMode>,
);
