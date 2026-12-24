import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type { HnServices } from "./lib/app-events.ts";
import { TRPCProvider } from "./lib/trpc.ts";

export function HnApp(props: { readonly services: HnServices }) {
  const { queryClient, trpcClient, router } = props.services;

  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>
  );
}
