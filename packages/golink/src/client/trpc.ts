import {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import type { QueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { z } from "zod";
import type { AppRouter } from "#shared/trpc-contract.ts";

export const { TRPCProvider, useTRPC } = createConsoleTRPCReact<AppRouter>();

export function createGolinkTRPCClient() {
  return createConsoleTRPCClient<AppRouter>();
}

/**
 * Keeps open Golink console sessions in sync with writes from other tabs or
 * REST/tRPC callers via the `events.changes` SSE stream, resyncing after a
 * dropped connection recovers.
 */
export function connectGolinkLiveUpdates(
  queryClient: QueryClient,
  trpcClient: ReturnType<typeof createGolinkTRPCClient>,
): () => void {
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  let needsResync = false;

  const invalidateAll = (): void => {
    void queryClient.invalidateQueries(trpc.links.list.queryFilter());
    void queryClient.invalidateQueries(trpc.links.history.queryFilter());
  };

  const subscription = trpcClient.events.changes.subscribe(undefined, {
    onData: () => {
      invalidateAll();
    },
    onConnectionStateChange: (state) => {
      if (state.state === "connecting" && state.error !== null) {
        needsResync = true;
      } else if (needsResync && state.state === "pending") {
        needsResync = false;
        invalidateAll();
      }
    },
  });

  return () => {
    subscription.unsubscribe();
  };
}

const ErrorDataSchema = z.object({
  zodError: z
    .object({ fieldErrors: z.record(z.string(), z.array(z.string())) })
    .nullish(),
});

/**
 * What a failed call says to the reader. Server-side Zod issues arrive as
 * `zodError`; the form validates the same rules first, so they are rare.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof TRPCClientError) {
    const data: unknown = error.data;
    const parsed = ErrorDataSchema.safeParse(data);
    const issues = Object.values(
      parsed.data?.zodError?.fieldErrors ?? {},
    ).flat();
    if (issues.length > 0) return issues.join(" ");
    if (error.message.trim().length > 0) return error.message;
  }
  return error instanceof Error && error.message.length > 0
    ? error.message
    : fallback;
}
