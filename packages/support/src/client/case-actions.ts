import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { trpcErrorCode } from "@shepherdjerred/console-client";
import { useRequestId, writeFailed } from "./inbox-data.ts";
import type { CaseActions, CaseChange } from "./inbox-model.ts";
import { useTRPCClient } from "./trpc.ts";

export function useCaseActions(scope: string, id: string): CaseActions {
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const codeDrafts = useQuery({
    queryKey: ["support", scope, "code-drafts-available"],
    queryFn: () => client.codeDraftsAvailable.query(),
  });
  const request = useRequestId();
  const mutation = useMutation({
    mutationFn: async ({
      change,
      revision,
    }: {
      change: CaseChange;
      revision: number;
    }) => {
      const input = {
        id,
        expectedRevision: revision,
        requestId: request.requestId({ id, revision, change }),
      };
      switch (change.action) {
        case "claim":
          return client.claim.mutate(input);
        case "discardDraft":
          return client.discardDraft.mutate(input);
        case "note":
          return client.note.mutate({ ...input, body: change.body });
        case "approve":
          return client.approve.mutate({ ...input, body: change.body });
        case "draftFromCode":
          return client.draftFromCode.mutate({
            ...input,
            question: change.question,
          });
        case "triage":
          return client.triage.mutate({ ...input, ...change.fields });
        case "link":
          return client.link.mutate({ ...input, trackerId: change.trackerId });
        case "trackerCreate":
          return client.trackerCreate.mutate({
            ...input,
            title: change.title,
            summary: change.summary,
          });
      }
    },
    onSuccess: async () => {
      request.complete();
      await queryClient.invalidateQueries({ queryKey: ["support", scope] });
    },
    onError: async (error) => {
      const code = trpcErrorCode(error);
      if (
        code === "CONFLICT" ||
        code === "FORBIDDEN" ||
        code === "UNAUTHORIZED" ||
        code === "NOT_FOUND"
      ) {
        await queryClient.invalidateQueries({ queryKey: ["support", scope] });
      }
    },
  });
  return {
    busy: mutation.isPending,
    canDraftFromCode: codeDrafts.data === true,
    error: mutation.error === null ? undefined : writeFailed(mutation.error),
    clearError: mutation.reset,
    searchTracker: (query, signal) =>
      client.trackerSearch.query({ query }, { signal }),
    run: (change: CaseChange, revision: number, onSuccess?: () => void) => {
      mutation.mutate(
        { change, revision },
        onSuccess === undefined ? undefined : { onSuccess },
      );
    },
  };
}
