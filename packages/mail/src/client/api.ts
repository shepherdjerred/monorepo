import type {
  AdminMessagesInput,
  AdminRetryResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { TRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { z } from "zod";
import type { AppRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";

import type { OutboxFilter } from "./format.ts";
import { OUTBOX_PAGE_SIZE } from "./outbox-paging.ts";
import { useTRPC } from "./trpc.ts";

const REFRESH_MS = 15_000;

const ErrorCodeSchema = z.object({ code: z.string() });

/** A failed call that the server answered with tRPC's `NOT_FOUND`. */
export function isNotFoundError(error: unknown): boolean {
  if (!(error instanceof TRPCClientError)) return false;
  const data: unknown = error.data;
  return ErrorCodeSchema.safeParse(data).data?.code === "NOT_FOUND";
}

/** A missing message stays missing; anything else is retried once. */
function retryUnlessNotFound(failureCount: number, error: unknown): boolean {
  return !isNotFoundError(error) && failureCount < 1;
}

/** One page of the filtered outbox as `messages.list` takes it. */
export function outboxListInput(
  filter: OutboxFilter,
  offset = 0,
): AdminMessagesInput {
  return {
    ...(filter.status === undefined ? {} : { status: filter.status }),
    ...(filter.client === undefined ? {} : { clientId: filter.client }),
    ...(filter.q === undefined ? {} : { q: filter.q }),
    limit: OUTBOX_PAGE_SIZE,
    offset,
  };
}

/**
 * After a retry: the detail shows the re-queued message at once, and the
 * detail, the outbox lists and the overview figures refetch.
 */
export async function applyRetryResult(
  queryClient: QueryClient,
  trpc: TRPCOptionsProxy<AppRouter>,
  id: string,
  result: AdminRetryResponse,
): Promise<void> {
  queryClient.setQueryData(trpc.messages.get.queryKey({ id }), result.message);
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: trpc.messages.get.queryKey({ id }),
    }),
    queryClient.invalidateQueries({
      queryKey: trpc.messages.list.pathKey(),
    }),
    queryClient.invalidateQueries({ queryKey: trpc.overview.queryKey() }),
  ]);
}

export function useAdminOverview() {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.overview.queryOptions(),
    refetchInterval: REFRESH_MS,
  });
}

export function useAdminMessages(filter: OutboxFilter, offset: number) {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.messages.list.queryOptions(outboxListInput(filter, offset)),
    refetchInterval: REFRESH_MS,
  });
}

export function useAdminMessageDetail(id: string) {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.messages.get.queryOptions({ id }),
    enabled: id.length > 0,
    retry: retryUnlessNotFound,
  });
}

export function useRetryMessageMutation(id: string) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.messages.retry.mutationOptions({
      onSuccess: async (result) => {
        await applyRetryResult(queryClient, trpc, id, result);
      },
    }),
  );
}
