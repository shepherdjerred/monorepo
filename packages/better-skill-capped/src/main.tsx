import "./report-errors.ts";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./components/app.tsx";
import { migrateStorage } from "./storage/migrate.ts";
import "#styles/globals.css";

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
