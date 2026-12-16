import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "@shepherdjerred/console-client/error-reporting";
import { RouterProvider } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { api, queryClient, TRPCProvider } from "#client/data/api.ts";
import { z } from "zod";
import { drafts } from "#client/data/drafts.ts";
import { listRestore } from "#client/data/list-restore.ts";
import { createTrackerRouter } from "#client/router.tsx";
import "./styles.css";

initConsoleBrowserErrors({
  service: "tracker",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
const HistoryKeySchema = z.object({ __TSR_key: z.string() });

// Arriving by an address or a link is a new visit, not a return, so a list
// must not resume where an earlier visit left off. A browser can keep the
// history entry, and with it the router's key, when the address is the same.
const arrivedKey = HistoryKeySchema.safeParse(globalThis.history.state).data
  ?.__TSR_key;
if (
  arrivedKey !== undefined &&
  performance
    .getEntriesByType("navigation")
    .some(
      (entry) =>
        entry instanceof PerformanceNavigationTiming &&
        entry.type === "navigate",
    )
) {
  listRestore.forget(arrivedKey);
}

const router = createTrackerRouter();

// Closing the tab would lose unsent text, so the browser asks first.
globalThis.addEventListener("beforeunload", (event) => {
  if (drafts.dirty()) {
    event.preventDefault();
  }
});

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing application root");
}
// Resolve the first route before the first render, so the shell and the page
// arrive in one commit.
async function start(element: Element) {
  await router.load();
  createRoot(element, { onCaughtError: reportCaughtConsoleError }).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={api} queryClient={queryClient}>
          <RouterProvider router={router} />
        </TRPCProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
void start(root);
