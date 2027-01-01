import { Loaded } from "@shepherdjerred/loaded";
import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import type { ExploreMessage } from "@scout-for-lol/data";
import { useExploreRuns } from "#src/components/explore/explore-runs-context.ts";
import type { ExploreChatActions } from "#src/components/explore/transcript/explore-transcript-actions.ts";
import { useExploreAbilities } from "#src/hooks/use-explore-abilities.ts";
import { useExploreConversation } from "#src/hooks/use-explore-conversation.ts";
import { useExploreModel } from "#src/hooks/use-explore-model.ts";
import { useExploreShare } from "#src/hooks/use-explore-share.ts";
import { useExploreTurnActions } from "#src/hooks/use-explore-turn-actions.ts";
import { analyticsMeta, track } from "#src/lib/analytics.ts";
import {
  conversationToMarkdown,
  downloadMarkdown,
  exportFilename,
} from "#src/lib/explore/explore-export.ts";
import { exploreTurnIsActive } from "#src/lib/explore/explore-turn-state.ts";
import { pageFailure, type PageFailure } from "#src/lib/query/page-failure.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useExploreParams } from "#src/lib/routes/route-params.ts";

/**
 * Everything the Explore page knows and does, apart from how it looks.
 *
 * Turns stream over SSE while conversation management goes through tRPC, so
 * the transcript is authoritative on the server and the page only mirrors it.
 * The active conversation lives in the URL (`/explore/:conversationId`), so
 * refresh, Back, and deep links keep their place; the in-flight turn's state
 * lives in the route-level Explore provider and is keyed by conversation, so
 * navigation detaches the page without cancelling or misplacing the run.
 */
export function useExplorePage() {
  const { conversationId = null } = useExploreParams();
  const navigate = useNavigate();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [error, setError] = useState<PageFailure | null>(null);
  const [restoredDraft, setRestoredDraft] = useState<string | null>(null);
  const runs = useExploreRuns();

  const {
    status,
    conversationState,
    statusQuery,
    enabled,
    refusal,
    servers,
    quota,
    transcript,
    messages,
    title,
    origin,
    shared,
    modelPickerEnabled,
    preferredModel,
    spending,
  } = useExploreConversation(conversationId);
  const { model, chooseModel, requestModel } = useExploreModel(
    conversationId,
    preferredModel,
    modelPickerEnabled,
  );

  const pendingTurn = runs.pendingTurn(conversationId);
  const turnActive = exploreTurnIsActive(pendingTurn, runs.discoverySettled);

  const share = useExploreShare({ conversationId, shareToken: shared });

  const setLeafMutation = useMutation(
    trpc.explore.setLeaf.mutationOptions({
      meta: analyticsMeta("explore_branch_selected"),
    }),
  );
  const refreshList = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: trpc.explore.list.queryKey(),
    });
  }, [queryClient, trpc.explore.list]);

  const refreshConversation = useCallback(
    async (_id: string): Promise<void> => {
      await queryClient.invalidateQueries({
        queryKey: trpc.explore.get.queryKey(),
      });
      await refreshList();
    },
    [queryClient, refreshList, trpc.explore.get],
  );

  const {
    startedConversationId,
    ask,
    handleEdit,
    handleRegenerate,
    handleRetry,
  } = useExploreTurnActions({
    model: requestModel,
    conversationId,
    messages,
    runs,
    setRestoredDraft,
  });

  const lastFailedVersionRef = useRef<string | null>(null);

  const handleSelectVersion = useCallback(
    async (messageId: string): Promise<void> => {
      if (conversationId === null) {
        return;
      }
      setError(null);
      lastFailedVersionRef.current = null;
      try {
        await setLeafMutation.mutateAsync({ conversationId, messageId });
        await refreshConversation(conversationId);
      } catch (mutationError) {
        lastFailedVersionRef.current = messageId;
        setError(pageFailure(mutationError));
      }
    },
    [conversationId, refreshConversation, setLeafMutation],
  );

  const messageActions = useMemo(
    () => ({
      onEdit: handleEdit,
      onRegenerate: handleRegenerate,
      onRetry: handleRetry,
    }),
    [handleEdit, handleRegenerate, handleRetry],
  );

  const retryTarget = useMemo(() => {
    const last = messages.at(-1);
    return last?.role === "user" ? last : null;
  }, [messages]);

  const onRetryError = useCallback(async (): Promise<void> => {
    if (error !== null) {
      setError(null);
      const failedVersion = lastFailedVersionRef.current;
      if (failedVersion !== null) {
        await handleSelectVersion(failedVersion);
      } else if (conversationId !== null) {
        await refreshConversation(conversationId);
      }
    } else if (runs.error(conversationId) !== null) {
      runs.clearError(conversationId);
      if (retryTarget !== null) {
        handleRetry(retryTarget);
      } else if (conversationId !== null) {
        await refreshConversation(conversationId);
      }
    } else if (share.error !== null) {
      if (shared === null) {
        share.share();
      } else {
        share.revoke();
      }
    }
  }, [
    conversationId,
    error,
    handleRetry,
    handleSelectVersion,
    refreshConversation,
    retryTarget,
    runs,
    share,
    shared,
  ]);

  const failure =
    error ?? runFailure(runs.error(conversationId)) ?? share.error;

  const chat = useExploreChat({
    conversationId,
    messages,
    title,
    shared: shared !== null,
    share,
    enabled,
  });

  return {
    conversationId,
    status,
    retryStatus: async () => {
      await statusQuery.refetch();
    },
    enabled,
    refusal,
    servers,
    conversation: {
      failed:
        conversationId !== null && conversationState.status === "error"
          ? Loaded.messageOf(conversationState.errors[0].error)
          : null,
      loading:
        conversationId !== null &&
        conversationState.status === "loading" &&
        pendingTurn === null,
      retry: async () => {
        await transcript.refetch();
      },
      title: conversationId === null ? "Explore" : title,
      voice: origin === "voice",
      messages,
    },
    turn: {
      startedConversationId,
      pending: pendingTurn,
      active: turnActive,
      discovering: !runs.discoverySettled,
      error: failure?.text ?? null,
      canRetry: failure?.canRetry ?? false,
      retryTargetId: retryTarget?.id,
      retry: onRetryError,
      dismiss: () => {
        if (error === null) share.clearError();
        else setError(null);
      },
      stop: () => {
        runs.stop(conversationId);
      },
      ask,
      restoredDraft,
      selectVersion: handleSelectVersion,
      messageActions,
    },
    chat,
    share,
    quota,
    model: {
      enabled: modelPickerEnabled,
      model,
      chooseModel,
      spending,
    },
    startNew: async () => {
      await navigate("/explore");
    },
  };
}

/** A failed run keeps only its text, so it is always offered again. */
function runFailure(text: string | null): PageFailure | null {
  return text === null ? null : { text, canRetry: true };
}

/** What can be done with the open chat; undefined until there is one. */
function useExploreChat(input: {
  readonly conversationId: string | null;
  readonly messages: ExploreMessage[];
  readonly title: string;
  readonly shared: boolean;
  readonly share: ReturnType<typeof useExploreShare>;
  readonly enabled: boolean;
}): ExploreChatActions | undefined {
  const { conversationId, messages, title, shared } = input;
  const { share: onShare, revoke: onRevoke, sharing, revoking } = input.share;
  const { reportGuildIds } = useExploreAbilities(input.enabled);
  return useMemo(
    () =>
      conversationId === null || messages.length === 0
        ? undefined
        : {
            shared,
            sharing,
            revoking,
            onShare,
            onRevoke,
            onExport: () => {
              track("explore_exported");
              downloadMarkdown(
                exportFilename(title),
                conversationToMarkdown(title, messages),
              );
            },
            reportGuildIds,
          },
    [
      conversationId,
      messages,
      onRevoke,
      onShare,
      reportGuildIds,
      revoking,
      shared,
      sharing,
      title,
    ],
  );
}
