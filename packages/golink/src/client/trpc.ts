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
  const { links } = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  const listFilter = links.list.queryFilter();
  const historyFilter = links.history.queryFilter();
  const refreshLinks = (): void => {
    void queryClient.invalidateQueries(listFilter);
    void queryClient.invalidateQueries(historyFilter);
  };

  let disconnected = false;
  const sub = trpcClient.events.changes.subscribe(undefined, {
    onData: refreshLinks,
    onConnectionStateChange: ({ state, error }) => {
      switch (state) {
        case "connecting": {
          if (error !== null) disconnected = true;
          break;
        }
        case "pending": {
          if (disconnected) {
            disconnected = false;
            refreshLinks();
          }
          break;
        }
        case "idle": {
          break;
        }
      }
    },
  });

  return () => {
    sub.unsubscribe();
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
