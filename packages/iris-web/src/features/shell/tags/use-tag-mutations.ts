import { useMutation, useQueryClient } from "@tanstack/react-query";
import { pushToast } from "#src/sync/toast-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

export function useTagMutations() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();

  const invalidateQuery = (queryKey: readonly unknown[]) => {
    Promise.resolve(queryClient.invalidateQueries({ queryKey })).catch(
      (error: unknown) => {
        console.error("[iris] Failed to invalidate tag query:", error);
      },
    );
  };
  const invalidateTags = () => {
    invalidateQuery(trpc.tags.list.queryKey());
  };
  const invalidateSessions = (sessionId?: string) => {
    invalidateQuery(trpc.sessions.list.queryKey());
    if (sessionId !== undefined) {
      invalidateQuery(trpc.sessions.get.queryKey({ sessionId }));
    }
  };

  const createTagMutation = useMutation({
    mutationFn: (input: { readonly name: string; readonly color: string }) =>
      client.tags.create.mutate(input),
    onSuccess: (tag) => {
      invalidateTags();
      pushToast({ message: `Created tag "${tag.name}"` });
    },
    onError: (error) => {
      pushToast({
        message:
          error instanceof Error ? error.message : "Could not create tag",
        tone: "danger",
      });
    },
  });

  const updateTagMutation = useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly name: string;
      readonly color: string;
    }) => client.tags.update.mutate(input),
    onSuccess: (tag) => {
      invalidateTags();
      pushToast({ message: `Updated tag "${tag.name}"` });
    },
    onError: (error) => {
      pushToast({
        message:
          error instanceof Error ? error.message : "Could not update tag",
        tone: "danger",
      });
    },
  });

  const deleteTagMutation = useMutation({
    mutationFn: (id: string) => client.tags.delete.mutate({ id }),
    onSuccess: () => {
      invalidateTags();
      invalidateSessions();
      pushToast({ message: "Deleted tag" });
    },
    onError: () => {
      pushToast({ message: "Could not delete tag", tone: "danger" });
    },
  });

  const setSessionTagsMutation = useMutation({
    mutationFn: (input: {
      readonly sessionId: string;
      readonly tagIds: readonly string[];
    }) =>
      client.sessions.setTags.mutate({
        sessionId: input.sessionId,
        tagIds: [...input.tagIds],
      }),
    onMutate: async (input) => {
      const listKey = trpc.sessions.list.queryKey();
      await queryClient.cancelQueries({ queryKey: listKey });
      const prev = queryClient.getQueryData(listKey);
      queryClient.setQueryData(listKey, (current) =>
        current?.map((s) =>
          s.id === input.sessionId ? { ...s, tagIds: [...input.tagIds] } : s,
        ),
      );
      return { prev };
    },
    onError: (_err, _input, ctx) => {
      if (ctx?.prev !== undefined) {
        queryClient.setQueryData(trpc.sessions.list.queryKey(), ctx.prev);
      }
      pushToast({ message: "Could not update chat tags", tone: "danger" });
    },
    onSettled: (_data, _err, input) => {
      invalidateSessions(input.sessionId);
    },
  });

  const createAndApplyTagMutation = useMutation({
    mutationFn: async (input: {
      readonly sessionId: string;
      readonly existingTagIds: readonly string[];
      readonly name: string;
      readonly color: string;
    }) => {
      const created = await client.tags.create.mutate({
        name: input.name,
        color: input.color,
      });
      await client.sessions.setTags.mutate({
        sessionId: input.sessionId,
        tagIds: [...new Set([...input.existingTagIds, created.id])],
      });
      return created;
    },
    onSuccess: (tag, input) => {
      invalidateTags();
      invalidateSessions(input.sessionId);
      pushToast({ message: `Added tag "${tag.name}"` });
    },
    onError: (error) => {
      pushToast({
        message: error instanceof Error ? error.message : "Could not add tag",
        tone: "danger",
      });
    },
  });

  const pending =
    createTagMutation.isPending ||
    updateTagMutation.isPending ||
    deleteTagMutation.isPending ||
    setSessionTagsMutation.isPending ||
    createAndApplyTagMutation.isPending;

  return {
    createTagMutation,
    updateTagMutation,
    deleteTagMutation,
    setSessionTagsMutation,
    createAndApplyTagMutation,
    pending,
  };
}
