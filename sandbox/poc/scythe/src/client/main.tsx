import "#client/styles/scythe.css";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Loaded,
  LoadingBlockDefaults,
  type LoadedErrors,
} from "#client/app/loaded.tsx";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { AssetProvider } from "#client/app/asset-context.tsx";
import { router } from "#client/app/router.tsx";
import { queryClient } from "#client/app/trpc.ts";

function renderDefaultError(errors: LoadedErrors): ReactNode {
  return (
    <div role="alert" className="error-banner">
      {Loaded.messageOf(errors[0].error)}
    </div>
  );
}

const rootElement = document.querySelector("#root");
if (rootElement === null) {
  throw new Error("Missing #root mount element");
}

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LoadingBlockDefaults
        fallback={<p style={{ padding: "1rem" }}>Loading...</p>}
        renderError={renderDefaultError}
      >
        <AssetProvider>
          <RouterProvider router={router} />
        </AssetProvider>
      </LoadingBlockDefaults>
    </QueryClientProvider>
  </StrictMode>,
);
