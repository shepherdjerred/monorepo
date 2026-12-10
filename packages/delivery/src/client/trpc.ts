import { QueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { z } from "zod";
import { createConsoleTRPCClient } from "@shepherdjerred/console-client";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { createChangeFeed } from "./change-feed.ts";

/** Without a live change feed, visible data still refreshes. */
const FALLBACK_POLL_MS = 30_000;

/** The browser's tRPC client: `/trpc` on this origin, queries batched. */
export const trpcClient = createConsoleTRPCClient<AppRouter>();

const FailureDataSchema = z.object({
  httpStatus: z.number().int(),
  code: z.string(),
  deliveryCode: z.string().nullable().optional(),
});

/**
 * A request Delivery answered with a refusal or failure: its HTTP status and
 * Delivery's own code (`CONFLICT`, `INVALID`, `PAUSED`, …), as the REST API
 * reported them. `null` for anything else, such as a network failure.
 */
export function deliveryFailure(
  error: unknown,
): { status: number; code: string } | null {
  if (!(error instanceof TRPCClientError)) return null;
  const data = FailureDataSchema.safeParse(error.data);
  if (!data.success) return null;
  return {
    status: data.data.httpStatus,
    code: data.data.deliveryCode ?? data.data.code,
  };
}

/** The one query cache: the change feed invalidates it, routes prefetch into it. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (failures, error) => {
        const failure = deliveryFailure(error);
        return failures < 1 && !(failure !== null && failure.status < 500);
      },
      refetchInterval: () =>
        feed.getSnapshot() === "live" ? false : FALLBACK_POLL_MS,
    },
  },
});

/** Committed changes, streamed over the `events.changes` subscription. */
export const feed = createChangeFeed(queryClient, (handlers) => {
  const subscription = trpcClient.events.changes.subscribe(undefined, {
    onData: handlers.onData,
    onConnectionStateChange: (state) => {
      if (state.state === "connecting" && state.error !== null)
        handlers.onConnectionLost();
    },
    onError: handlers.onClosed,
    onComplete: handlers.onClosed,
  });
  return () => {
    subscription.unsubscribe();
  };
});

/** TanStack Query options for every procedure: `trpc.<path>.queryOptions()`. */
export const trpc = createTRPCOptionsProxy<AppRouter>({
  client: trpcClient,
  queryClient,
});
