/** Every change to a transaction: apply it, say so, and offer to undo it. */

import { Toast } from "@base-ui/react/toast";
import { plural } from "@shepherdjerred/finance/client/format.ts";
import {
  problemOf,
  useTRPC,
  useTRPCClient,
} from "@shepherdjerred/finance/client/trpc.ts";
import type { EditResult } from "@shepherdjerred/finance/server/transactions/edits.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { acceptInParts, type PartsResult, undoParts } from "./edit-parts.ts";

const EDIT_KEY = ["edit"];

/**
 * The server keeps undo steps in memory, so an offer must not outlive its use.
 * Hovering, or leaving the tab, stops a toast's own clock but not this one.
 */
const UNDO_OFFER_MS = 60_000;

type Edit = {
  readonly run: () => Promise<PartsResult>;
  /** What to say once it worked. */
  readonly done: (result: PartsResult) => string;
  /** Leave the review list at once, without waiting for the server. */
  readonly sorted?: readonly string[];
  /** Move to the flagged ones, or back, just as quickly. */
  readonly flagged?: { readonly id: string; readonly to: boolean };
};

/** One edit, in the shape of several. */
async function whole(edit: Promise<EditResult>): Promise<PartsResult> {
  const { ids, undoId } = await edit;
  return { ids, undoIds: undoId === null ? [] : [undoId], problem: null };
}

function acceptedText({ ids, problem }: PartsResult): string {
  const text = `${plural(ids.length, "transaction")} sorted.`;
  return problem === null
    ? text
    : `${text} The rest did not work. ${problemOf(problem)}`;
}

function undoneText(expected: number, { ids, problem }: PartsResult): string {
  const left = expected - ids.length;
  if (left === 0) return "Undone.";
  return problem === null
    ? `Undone, except ${plural(left, "transaction")} that changed since.`
    : `Undone, except ${plural(left, "transaction")}. ${problemOf(problem)}`;
}

type Named = { readonly id: string; readonly merchant: string };

export function useEdits() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const toasts = Toast.useToastManager();

  const { mutate } = useMutation({
    mutationKey: EDIT_KEY,
    // One at a time and in order, however quickly they are tapped.
    scope: { id: "edit" },
    mutationFn: (edit: Edit) => edit.run(),
    onMutate: async ({ sorted, flagged }) => {
      if (sorted === undefined && flagged === undefined) return;
      const list = trpc.review.list.queryKey();
      const count = trpc.review.count.queryKey();
      await Promise.all([
        queryClient.cancelQueries({ queryKey: list }),
        queryClient.cancelQueries({ queryKey: count }),
      ]);
      const before = queryClient.getQueryData(list);
      const after = before
        ?.filter((item) => sorted?.includes(item.transaction.id) !== true)
        .map((item) =>
          item.transaction.id === flagged?.id
            ? {
                ...item,
                isUsual: false,
                transaction: { ...item.transaction, flagged: flagged.to },
              }
            : item,
        );
      if (after === undefined) return;
      queryClient.setQueryData(list, after);
      queryClient.setQueryData(count, after.length);
    },
    onSuccess: (result, { done }) => {
      const { ids, undoIds } = result;
      toasts.close();
      const toastId = toasts.add({
        title: done(result),
        ...(undoIds.length === 0
          ? {}
          : {
              actionProps: {
                children: "Undo",
                onClick: () => {
                  undo(undoIds, ids.length);
                },
              },
            }),
      });
      if (undoIds.length > 0) {
        setTimeout(() => {
          toasts.close(toastId);
        }, UNDO_OFFER_MS);
      }
    },
    onError: (error) => {
      toasts.add({
        title: `That did not work. ${problemOf(error)}`,
        priority: "high",
      });
    },
    onSettled: async () => {
      // A refresh in the middle of several edits would bring rows back.
      if (queryClient.isMutating({ mutationKey: EDIT_KEY }) === 1) {
        try {
          await queryClient.invalidateQueries();
        } catch (error) {
          toasts.add({
            title: `Could not refresh. ${problemOf(error)}`,
            priority: "high",
          });
        }
      }
    },
  });

  function undo(undoIds: readonly string[], count: number): void {
    mutate({
      run: () =>
        undoParts(undoIds, (undoId) =>
          client.transactions.undo.mutate({ undoId }),
        ),
      done: (result) => undoneText(count, result),
    });
  }

  return {
    setCategory: ({ id, merchant }: Named, category: string) => {
      mutate({
        run: () =>
          whole(client.transactions.setCategory.mutate({ id, category })),
        done: () => `${merchant} is in ${category}.`,
        sorted: [id],
      });
    },
    approve: ({ id, merchant }: Named) => {
      mutate({
        run: () => whole(client.transactions.approve.mutate({ id })),
        done: () => `${merchant} is sorted.`,
        sorted: [id],
      });
    },
    acceptUsual: (ids: readonly string[]) => {
      mutate({
        run: () =>
          acceptInParts(ids, (part) =>
            client.review.acceptUsual.mutate({ ids: part }),
          ),
        done: acceptedText,
        sorted: ids,
      });
    },
    setHidden: ({ id, merchant }: Named, hidden: boolean) => {
      mutate({
        run: () => whole(client.transactions.setHidden.mutate({ id, hidden })),
        done: () =>
          hidden
            ? `${merchant} is hidden and no longer counts.`
            : `${merchant} counts again.`,
        ...(hidden ? { sorted: [id] } : {}),
      });
    },
    setFlagged: ({ id, merchant }: Named, flagged: boolean) => {
      mutate({
        run: () =>
          whole(client.transactions.setFlagged.mutate({ id, flagged })),
        done: () =>
          flagged
            ? `${merchant} stays in Review until you settle it.`
            : `${merchant} is not marked as wrong any more.`,
        flagged: { id, to: flagged },
      });
    },
  };
}
