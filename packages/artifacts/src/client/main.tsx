import "./zod-config.ts";
import "@shepherdjerred/console-ui/styles/index.css";
import "./styles/base.css";
import "./styles/viewers.css";
import "./styles/review.css";
import "./styles/pages.css";
import "./styles/canvas.css";
import "./styles/shell.css";

import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/artifacts/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TRPCProvider } from "./data/api.ts";
import { installCommentCursor } from "./lib/pin-shape.ts";
import { createArtifactsRouter } from "./router.tsx";

installCommentCursor();

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("Artifacts client is missing #root element");
}

const queryClient = createConsoleQueryClient();
const trpcClient = createConsoleTRPCClient<AppRouter>();
const router = createArtifactsRouter();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
