import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TRPCProvider, trpcClient } from "#account/web/trpc.ts";
import { AccountsPage } from "./accounts/accounts-page.tsx";
import { SettingsPage } from "./settings/settings-page.tsx";

export function AccountSite({
  result,
}: {
  /** What the address said about the step that led here. */
  readonly result: URLSearchParams;
}) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {location.pathname === "/accounts" ? (
          <AccountsPage result={result} />
        ) : (
          <SettingsPage />
        )}
      </TRPCProvider>
    </QueryClientProvider>
  );
}
