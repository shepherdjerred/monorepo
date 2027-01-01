import { useMutation, useQueryClient } from "@tanstack/react-query";
import { formatCount } from "@shepherdjerred/console-ui";
import { errorMessage } from "@shepherdjerred/antispam/client/format.ts";
import { useTRPC } from "@shepherdjerred/antispam/client/trpc.ts";
import type { Notice } from "@shepherdjerred/antispam/client/views/notice-banner.tsx";

export function useVerdictMutations(options: {
  readonly setNotice: (notice: Notice | null) => void;
  readonly setPendingVerdictId: (id: string | null) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const invalidateAll = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.overview.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.corpus.stats.queryKey() }),
      queryClient.invalidateQueries({
        queryKey: trpc.verdicts.list.queryKey(),
      }),
    ]);
  };

  const reconcileMutation = useMutation(
    trpc.reconcile.trigger.mutationOptions({
      onSuccess: async (result) => {
        options.setNotice({
          severity: "ok",
          text: `Reconciled ${formatCount(result.processed)} events (${formatCount(result.verdictsCreated)} verdicts created, ${formatCount(result.feedbackRecorded)} feedback recorded).`,
        });
        await invalidateAll();
      },
      onError: (error) => {
        options.setNotice({
          severity: "error",
          text: `Reconcile failed: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const undoMutation = useMutation(
    trpc.verdicts.undo.mutationOptions({
      onSuccess: async (updated) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "ok",
          text: `Undid action for ${updated.fromAddress}.`,
        });
        await invalidateAll();
      },
      onError: (error) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "error",
          text: `Undo failed: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const rescueMutation = useMutation(
    trpc.verdicts.rescueAndAllow.mutationOptions({
      onSuccess: async (result) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "ok",
          text: `Rescued and allowlisted ${result.verdict.fromAddress}.`,
        });
        await invalidateAll();
      },
      onError: (error) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "error",
          text: `Rescue & allow failed: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const labelMutation = useMutation(
    trpc.verdicts.label.mutationOptions({
      onSuccess: async (result) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "ok",
          text: `Saved corpus label "${result.label.trueVerdict}" for ${result.verdict.fromAddress}.`,
        });
        await invalidateAll();
      },
      onError: (error) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "error",
          text: `Label failed: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const markNativeSpamMutation = useMutation(
    trpc.verdicts.markNativeSpam.mutationOptions({
      onSuccess: async (updated) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "ok",
          text: `Marked ${updated.fromAddress} as Native Spam.`,
        });
        await invalidateAll();
      },
      onError: (error) => {
        options.setPendingVerdictId(null);
        options.setNotice({
          severity: "error",
          text: `Mark as spam failed: ${errorMessage(error)}`,
        });
      },
    }),
  );

  const isMutating =
    undoMutation.isPending ||
    rescueMutation.isPending ||
    labelMutation.isPending ||
    markNativeSpamMutation.isPending;

  return {
    reconcileMutation,
    undoMutation,
    rescueMutation,
    labelMutation,
    markNativeSpamMutation,
    isMutating,
  };
}
