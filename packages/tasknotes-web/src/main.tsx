import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { App } from "#app/app.tsx";
import { registerOfflineShell } from "#app/offline-shell.ts";
import "#ui/styles.css";
import "#ui/wave4.css";

const root = document.querySelector("#root");
if (root === null) throw new Error("TaskNotes is missing #root");
const router = createBrowserRouter([{ path: "*", element: <App /> }]);
const queryClient = new QueryClient();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
void registerOfflineShell();
