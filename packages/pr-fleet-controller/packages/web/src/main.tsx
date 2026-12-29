import "./report-errors.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createFailedRequestReporter,
  failedRequestHandlers,
} from "@shepherdjerred/bugsink-config/browser-failures";
import { App } from "./app.tsx";
import "./styles.css";

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Missing #root element");
}

const onFailedRequest = failedRequestHandlers(createFailedRequestReporter());
const queryClient = new QueryClient({
  queryCache: new QueryCache(onFailedRequest.query),
  mutationCache: new MutationCache(onFailedRequest.mutation),
});

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
