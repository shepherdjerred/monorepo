import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/support/router";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

test("renders ConsoleShell and page header at the index route", async () => {
  const queryClient = createConsoleQueryClient();
  const trpcClient = createConsoleTRPCClient<AppRouter>({
    url: "http://localhost/trpc",
  });
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/?subject=ops"] }),
  );
  await router.load();
  const html = renderToString(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
  expect(html).toContain("ui-shell");
  expect(html).toContain("ui-header");
  expect(html).toContain("Support");
});
