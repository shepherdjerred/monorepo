import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTRPC, useTRPCClient } from "./api.ts";

/** Every write may change any view, so every query is refetched. */
function useRefresh(): () => void {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries();
  };
}

export function useSetKeep() {
  const trpc = useTRPC();
  return useMutation(
    trpc.boards.setKeep.mutationOptions({ onSuccess: useRefresh() }),
  );
}

export function useArchive() {
  const trpc = useTRPC();
  return useMutation(
    trpc.boards.archive.mutationOptions({ onSuccess: useRefresh() }),
  );
}

export function useCreateThread() {
  const trpc = useTRPC();
  return useMutation(
    trpc.threads.create.mutationOptions({ onSuccess: useRefresh() }),
  );
}

export function useReply() {
  const client = useTRPCClient();
  return useMutation({
    mutationFn: (input: { threadId: string; body: string }) =>
      client.threads.reply.mutate({ ...input, resolve: false }),
    onSuccess: useRefresh(),
  });
}

export function useSetResolved() {
  const client = useTRPCClient();
  return useMutation({
    mutationFn: (input: { threadId: string; resolved: boolean }) =>
      input.resolved
        ? client.threads.resolve.mutate({ threadId: input.threadId })
        : client.threads.reopen.mutate({ threadId: input.threadId }),
    onSuccess: useRefresh(),
  });
}

export function useEditComment() {
  const trpc = useTRPC();
  return useMutation(
    trpc.threads.editComment.mutationOptions({ onSuccess: useRefresh() }),
  );
}

export function useDeleteComment() {
  const trpc = useTRPC();
  return useMutation(
    trpc.threads.deleteComment.mutationOptions({ onSuccess: useRefresh() }),
  );
}

export function useRedeliver() {
  const trpc = useTRPC();
  return useMutation(
    trpc.feedback.redeliver.mutationOptions({ onSuccess: useRefresh() }),
  );
}

export function useSaveArtifactState() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.state.save.mutationOptions({
      onSuccess(saved) {
        queryClient.setQueryData(
          trpc.state.get.queryKey({ artifactId: saved.artifactId }),
          saved,
        );
      },
    }),
  );
}

export function useSubmitArtifactState() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.state.submit.mutationOptions({
      onSuccess(result) {
        queryClient.setQueryData(
          trpc.state.get.queryKey({ artifactId: result.state.artifactId }),
          result.state,
        );
        void queryClient.invalidateQueries({
          queryKey: trpc.threads.list.queryKey(),
        });
        void queryClient.invalidateQueries({
          queryKey: trpc.feedback.pending.queryKey(),
        });
        void queryClient.invalidateQueries({
          queryKey: trpc.inbox.list.queryKey(),
        });
      },
    }),
  );
}
