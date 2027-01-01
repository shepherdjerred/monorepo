import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TRPCProvider, trpcClient } from "#account/web/trpc.ts";
import { SettingsPage } from "./settings/settings-page.tsx";

export function AccountSite() {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <SettingsPage />
      </TRPCProvider>
    </QueryClientProvider>
  );
}
