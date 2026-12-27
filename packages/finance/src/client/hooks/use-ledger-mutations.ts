import { useWorkbench } from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export function useLedgerMutations({
  toastEmptyUndo = true,
}: {
  readonly toastEmptyUndo?: boolean;
} = {}) {
  const { inspect, showToast } = useWorkbench();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const invalidateLedger = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.overview.get.queryKey() }),
      queryClient.invalidateQueries({
        queryKey: trpc.transactions.list.queryKey(),
      }),
    ]);
  };

  const approveMutation = useMutation(
    trpc.transactions.approve.mutationOptions({
      onSuccess: (res) => {
        void invalidateLedger();
        showToast(`Approved ${res.transaction.merchant}`, true);
        if (res.nextPendingId !== null) {
          inspect({ type: "tx", id: res.nextPendingId });
        }
      },
    }),
  );

  const undoMutation = useMutation(
    trpc.transactions.undo.mutationOptions({
      onSuccess: (res) => {
        void invalidateLedger();
        if (res.focusId !== null) inspect({ type: "tx", id: res.focusId });
        if (toastEmptyUndo || res.revertedIds.length > 0) {
          const suffix = res.revertedIds.length === 1 ? "" : "s";
          showToast(
            `Reverted ${String(res.revertedIds.length)} approval${suffix}`,
            false,
          );
        }
      },
    }),
  );

  return { invalidateLedger, approveMutation, undoMutation };
}
