import "./report-errors.ts";
import { reportCaughtBrowserError } from "@shepherdjerred/bugsink-config/browser";
import { failedRequestHandlers } from "@shepherdjerred/bugsink-config/browser-failures";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { App } from "#app/app.tsx";
import { registerOfflineShell } from "#app/offline-shell.ts";
import { reportFailedRequest } from "#sync/failed-requests.ts";
import "#ui/styles.css";
import "#ui/wave4.css";

const root = document.querySelector("#root");
if (root === null) throw new Error("TaskNotes is missing #root");
const router = createBrowserRouter([{ path: "*", element: <App /> }]);
const onFailure = failedRequestHandlers(reportFailedRequest);
const queryClient = new QueryClient({
  queryCache: new QueryCache(onFailure.query),
  mutationCache: new MutationCache(onFailure.mutation),
});

createRoot(root, { onCaughtError: reportCaughtBrowserError }).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
void registerOfflineShell();
