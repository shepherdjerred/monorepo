import { useMemo } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import {
  TRPCProvider,
  createHnQueryClient,
  createHnTrpcClient,
} from "./lib/trpc.ts";
import { createHnRouter } from "./router.tsx";

export function HnApp(props?: { readonly trpcUrl?: string }) {
  const queryClient = useMemo(() => createHnQueryClient(), []);
  const trpcClient = useMemo(
    () => createHnTrpcClient(props?.trpcUrl ?? "/trpc"),
    [props?.trpcUrl],
  );
  const router = useMemo(() => createHnRouter(), []);

  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  );
}
