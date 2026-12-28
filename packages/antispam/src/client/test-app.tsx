import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import type { TRPCClient } from "@trpc/client";
import type { AppRouter } from "@shepherdjerred/antispam/router.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

export async function createAntispamTestElement(options: {
  readonly entry: string;
  readonly queryClient: QueryClient;
  readonly trpcClient: TRPCClient<AppRouter>;
}): Promise<React.JSX.Element> {
  const history = createMemoryHistory({ initialEntries: [options.entry] });
  const router = createAppRouter(history);
  await router.load();
  return (
    <QueryClientProvider client={options.queryClient}>
      <TRPCProvider
        queryClient={options.queryClient}
        trpcClient={options.trpcClient}
      >
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  );
}
