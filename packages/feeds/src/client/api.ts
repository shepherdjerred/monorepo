import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import type {
  EntriesResponse,
  EntryView,
} from "@shepherdjerred/feeds/shared/contract.ts";
import type { AppRouter } from "@shepherdjerred/feeds/trpc-contract";

export const { TRPCProvider, useTRPC, useTRPCClient } =
  createConsoleTRPCReact<AppRouter>();

export function createFeedsTRPCClient() {
  return createConsoleTRPCClient<AppRouter>();
}

export type EntriesFilter = {
  readonly view: EntryView;
  readonly category?: string | undefined;
  readonly feedId?: number | undefined;
  readonly q?: string | undefined;
};

function useInvalidateFeedsConsoleQueries(): () => void {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  return () => {
    void queryClient.invalidateQueries({
      queryKey: trpc.summary.get.pathKey(),
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.entries.list.pathKey(),
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.feeds.list.pathKey(),
    });
  };
}

export function useSummary() {
  const trpc = useTRPC();
  return useQuery(trpc.summary.get.queryOptions());
}

export function useFeedsList(enabled = true) {
  const trpc = useTRPC();
  return useQuery(trpc.feeds.list.queryOptions(undefined, { enabled }));
}

export function useEntries(filter: EntriesFilter, enabled = true) {
  const trpc = useTRPC();
  const trimmedQuery = filter.q?.trim();
  return useInfiniteQuery(
    trpc.entries.list.infiniteQueryOptions(
      {
        view: filter.view,
        ...(filter.category === undefined ? {} : { category: filter.category }),
        ...(filter.feedId === undefined ? {} : { feedId: filter.feedId }),
        ...(trimmedQuery === undefined || trimmedQuery.length === 0
          ? {}
          : { q: trimmedQuery }),
      },
      {
        enabled,
        initialCursor: null,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
      },
    ),
  );
}

export function useUpdateEntriesState() {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const invalidate = useInvalidateFeedsConsoleQueries();
  return useMutation(
    trpc.entries.updateState.mutationOptions({
      onMutate: async (input) => {
        const entriesPathKey = trpc.entries.list.pathKey();
        await queryClient.cancelQueries({ queryKey: entriesPathKey });
        const idSet = new Set(input.ids);
        queryClient.setQueriesData<InfiniteData<EntriesResponse>>(
          { queryKey: entriesPathKey },
          (existing) => {
            if (existing === undefined) return existing;
            return {
              ...existing,
              pages: existing.pages.map((page) => ({
                ...page,
                items: page.items.map((item) =>
                  idSet.has(item.id)
                    ? {
                        ...item,
                        isRead: input.isRead ?? item.isRead,
                        isStarred: input.isStarred ?? item.isStarred,
                      }
                    : item,
                ),
              })),
            };
          },
        );
      },
      onSettled: invalidate,
    }),
  );
}

export function useMarkAllRead() {
  const trpc = useTRPC();
  return useMutation(
    trpc.entries.markAllRead.mutationOptions({
      onSuccess: useInvalidateFeedsConsoleQueries(),
    }),
  );
}

export function useRefreshFeeds() {
  const trpc = useTRPC();
  return useMutation(
    trpc.refresh.run.mutationOptions({
      onSuccess: useInvalidateFeedsConsoleQueries(),
    }),
  );
}

export function useCreateUserFeed() {
  const trpc = useTRPC();
  return useMutation(
    trpc.feeds.create.mutationOptions({
      onSuccess: useInvalidateFeedsConsoleQueries(),
    }),
  );
}

export function useUpdateUserFeed() {
  const trpc = useTRPC();
  return useMutation(
    trpc.feeds.update.mutationOptions({
      onSuccess: useInvalidateFeedsConsoleQueries(),
    }),
  );
}

export function useDeleteUserFeed() {
  const trpc = useTRPC();
  return useMutation(
    trpc.feeds.delete.mutationOptions({
      onSuccess: useInvalidateFeedsConsoleQueries(),
    }),
  );
}
