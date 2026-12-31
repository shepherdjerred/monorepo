import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

async function renderRoute(entry: string): Promise<string> {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [httpBatchLink({ url: "http://localhost/trpc" })],
  });
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [entry] }),
  );
  await router.load();
  return renderToString(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("test-engine routes SSR", () => {
  test.each([
    ["/?window=7", "Test Engine"],
    ["/workspaces?window=14", "Workspaces"],
    ["/flakes?window=14", "Flaky Tests"],
    ["/slow?window=30", "Slowest Tests"],
    ["/coverage?window=14&scope=unit", "Coverage"],
    ["/coverage?window=14&scope=compare", "Coverage"],
    ["/evals?window=14", "Evals"],
    ["/runs?testClass=browser&trigger=main", "Runs"],
    ["/runs/run-123", "Run detail"],
    ["/runs/run-123?status=failed", "Run detail"],
    ["/runs/run-123?status=all", "Run detail"],
  ])("renders %s with shell and header", async (path, expectedHeading) => {
    const html = await renderRoute(path);
    expect(html).toContain("ui-shell");
    expect(html).toContain("ui-header");
    expect(html).toContain(expectedHeading);
  });
});
