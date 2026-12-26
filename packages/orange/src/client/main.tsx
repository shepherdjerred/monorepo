import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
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
import { setSsrClock } from "./lib/time.ts";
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

const app = (
  <StrictMode>
    <HnApp services={services} />
  </StrictMode>
);

if (rootElement.hasChildNodes()) {
  // Match the server's pre-loaded router state (and skip TanStack Router's
  // CSR-only Suspense wrapper) before hydrating so React sees the exact same tree.
  services.router.ssr = { manifest: undefined };
  await services.router.load();
  hydrateRoot(rootElement, app, {
    onCaughtError: reportCaughtError,
  });
  // Release the pinned SSR timestamp once initial hydration has painted.
  requestAnimationFrame(() => {
    setSsrClock(undefined);
  });
} else {
  createRoot(rootElement, {
    onCaughtError: reportCaughtError,
  }).render(app);
}
