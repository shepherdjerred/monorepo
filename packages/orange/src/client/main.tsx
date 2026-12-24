import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/views.css";
import "./styles/filters.css";
import "./styles/comments.css";
import { HnApp } from "./app.tsx";
import { startAppEvents } from "./lib/app-events.ts";
import { createHnQueryClient, createHnTrpcClient } from "./lib/trpc.ts";
import { createHnRouter } from "./router.tsx";

initStaticBrowserErrors({
  dsn: "https://6a2c436f2c506818562018770a51fb47@logging.sjer.red/49",
  service: "orange",
  hostname: location.hostname,
  allowedHosts: ["orange.sjer.red", "orange.tailnet-1a49.ts.net"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});

const rootElement = document.querySelector("#root");
if (rootElement === null) {
  throw new Error("Missing #root mount element");
}

const services = {
  queryClient: createHnQueryClient(),
  trpcClient: createHnTrpcClient(),
  router: createHnRouter(),
};
startAppEvents(services);

createRoot(rootElement, {
  onCaughtError: reportCaughtBrowserError,
}).render(
  <StrictMode>
    <HnApp services={services} />
  </StrictMode>,
);
