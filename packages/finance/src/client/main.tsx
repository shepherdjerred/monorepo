import { QueryClient } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { router } from "./router.tsx";
import { applyTheme } from "./shell/theme.ts";
import "./styles/index.css";
import { trpcClient } from "./trpc.ts";

const root = document.querySelector("#root");
if (root === null) throw new Error("Missing #root mount element");

applyTheme();
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
});

createRoot(root).render(
  <StrictMode>
    <App queryClient={queryClient} router={router} trpcClient={trpcClient} />
  </StrictMode>,
);
