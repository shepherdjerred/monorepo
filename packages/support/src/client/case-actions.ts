import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { trpcErrorCode } from "@shepherdjerred/console-client";
import type { z } from "zod";
import type { TriageSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import { useRequestId, writeFailed } from "./inbox-data.ts";
import { useTRPCClient } from "./trpc.ts";

type TriageChange = Pick<
  z.input<typeof TriageSchema>,
  "state" | "priority" | "kind" | "dueAt"
>;
export type CaseChange =
  | { readonly action: "claim" | "discardDraft" }
  | { readonly action: "note" | "approve"; readonly body: string }
  | { readonly action: "draftFromCode"; readonly question: string }
  | { readonly action: "triage"; readonly fields: TriageChange }
  | { readonly action: "link"; readonly trackerId: string | null };

export function useCaseActions(scope: string, id: string) {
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
    run: (change: CaseChange, revision: number, onSuccess?: () => void) => {
      mutation.mutate(
        { change, revision },
        onSuccess === undefined ? undefined : { onSuccess },
      );
    },
  };
}
export type CaseActions = ReturnType<typeof useCaseActions>;
