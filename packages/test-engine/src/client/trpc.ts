import { trpcErrorCode } from "@shepherdjerred/console-client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { useQuery } from "@tanstack/react-query";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";
import type { WindowDays } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();

/**
 * Second argument to `queryOptions` for the queries that scan stored
 * executions: leaving the page, or changing its window or filters, aborts the
 * request, which also stops the query in the database.
 */
export const CANCELLABLE = { trpc: { abortOnUnmount: true } } as const;

export function useWorkspaceHealth(windowDays: WindowDays) {
  const trpc = useTRPC();
  return useQuery(
    trpc.overview.workspaces.queryOptions({ windowDays }, CANCELLABLE),
  );
}

/**
 * Retries one dropped connection, but not an answer from the server. Asking
 * again after a database timeout would only run the same slow query twice.
 */
export function shouldRetryQuery(failures: number, error: Error): boolean {
  return failures < 1 && trpcErrorCode(error) === undefined;
}
