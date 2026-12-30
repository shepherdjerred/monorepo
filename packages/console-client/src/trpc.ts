import {
  createTRPCClient,
  routerType,
  httpBatchLink,
  httpLink,
  httpSubscriptionLink,
  splitLink,
  TRPCClientError,
} from "@trpc/client";
import type { AnyTRPCRouter } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { z } from "zod";
import { createConsoleTelemetryLink } from "./telemetry-trpc.ts";

export type ConsoleTRPCClientOptions = {
  /** @default "/trpc", same origin */
  readonly url?: string;
  /**
   * Sends queries made together as one request. The response waits for the
   * slowest of them, and cancelling one does not stop it on the server, so turn
   * this off where a page mixes quick queries with slow ones.
   * @default true
   */
  readonly batch?: boolean;
};

/**
 * The browser's tRPC client: queries and mutations batch over HTTP by default,
 * subscriptions stream over SSE (`httpSubscriptionLink`, as Hub does).
 */
export function createConsoleTRPCClient<TRouter extends AnyTRPCRouter>(
  options: ConsoleTRPCClientOptions = {},
) {
  const url = options.url ?? "/trpc";
  const batched = options.batch !== false;
  return createTRPCClient({
    router: routerType<TRouter>(),
    links: [
      createConsoleTelemetryLink<TRouter>({ batched }),
      splitLink({
        condition: (operation) => operation.type === "subscription",
        true: httpSubscriptionLink({ url }),
        false: batched
          ? httpBatchLink<AnyTRPCRouter>({ url })
          : httpLink({ url }),
      }),
    ],
  });
}

/**
 * The TanStack Query bindings for one console's router:
 * `{ TRPCProvider, useTRPC, useTRPCClient }` from
 * `@trpc/tanstack-react-query`. Call once per app at module scope.
 */
export function createConsoleTRPCReact<TRouter extends AnyTRPCRouter>() {
  return createTRPCContext<TRouter>();
}

const TRPCErrorDataSchema = z.object({
  code: z.string().optional(),
  zodError: z
    .object({
      formErrors: z.array(z.string()).optional(),
      fieldErrors: z.record(z.string(), z.array(z.string())),
    })
    .nullish(),
});

function trpcErrorData(error: unknown) {
  if (!(error instanceof TRPCClientError)) return;
  const data: unknown = error.data;
  return TRPCErrorDataSchema.safeParse(data).data;
}

/** A failed call's tRPC error code (`NOT_FOUND`, `CONFLICT`, …), if any. */
export function trpcErrorCode(error: unknown): string | undefined {
  return trpcErrorData(error)?.code;
}

/**
 * What a failed call says to the reader: the server's Zod issues when it
 * refused the input (`createConsoleTRPC` sends them as `zodError`), otherwise
 * its message, otherwise `fallback`.
 */
export function trpcErrorMessage(error: unknown, fallback: string): string {
  const zodError = trpcErrorData(error)?.zodError;
  const issues = [
    ...(zodError?.formErrors ?? []),
    ...Object.values(zodError?.fieldErrors ?? {}).flat(),
  ];
  if (issues.length > 0) return issues.join(" ");
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : fallback;
}
