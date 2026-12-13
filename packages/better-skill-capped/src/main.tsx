import React from "react";
import { createRoot } from "react-dom/client";
import * as Sentry from "@sentry/react";
import { bugsinkBrowserOptions } from "@shepherdjerred/bugsink-config";
import { sanitizeBrowserStackFrames } from "@shepherdjerred/bugsink-config/browser";
import App from "./components/app.tsx";
import { migrateStorage } from "./storage/migrate.ts";
import "#styles/globals.css";

// VITE_BUGSINK_RELEASE is not currently injected for this package (the deploy
// entry has no buildEnvVars), so release is undefined until that changes.
// bugsinkBrowserOptions narrows the untyped value to `string | undefined`.
Sentry.init({
  ...bugsinkBrowserOptions({
    dsn: "https://34fcb766ca0f49499b001635c5cc5cb2@bugsink.sjer.red/3",
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_BUGSINK_RELEASE,
  }),
  beforeSend: sanitizeBrowserStackFrames,
});

// One-time localStorage migration (legacy caches and v1 bookmark/watch-status
// shapes) must complete before anything reads the stores. It runs on
// `safeStorage`, so a browser that blocks or has exhausted site storage cannot
// throw here and leave the page blank before React ever mounts.
migrateStorage();

const container = document.querySelector("#root");
if (!container) {
  throw new Error("Root element not found");
}
const root = createRoot(container);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
