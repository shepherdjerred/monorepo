import type { AppRouter } from "@shepherdjerred/finance/server/router.ts";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type { TRPCClient } from "@trpc/client";
import type { createFinanceRouter } from "./router.tsx";
import { LoadFailed } from "./shell/load-failed.tsx";
import { ToastProvider } from "./shell/toasts.tsx";
import { TRPCProvider } from "./trpc.ts";

export function App({
  queryClient,
  router,
  trpcClient,
}: {
  readonly queryClient: QueryClient;
  readonly router: ReturnType<typeof createFinanceRouter>;
  readonly trpcClient: TRPCClient<AppRouter>;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <LoadingBlockDefaults
          fallback={
            <p className="waiting" role="status">
              Loading…
            </p>
          }
          renderError={(errors) => <LoadFailed errors={errors} />}
        >
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </LoadingBlockDefaults>
      </TRPCProvider>
    </QueryClientProvider>
  );
}
