import type { resolveActiveBranch } from "@shepherdjerred/iris-protocol/branch";
import type {
  PendingQuestion,
  ResearchWorkerState,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type { UiHostAction } from "@shepherdjerred/iris-protocol/ui-nodes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { handleInteractiveSseEvent } from "#src/features/chat/interactive/interactive-helpers.ts";
import { startSessionRepair } from "#src/sync/repair/session-repair.ts";
import { useSessionMutations } from "#src/features/chat/use-session-mutations.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { maybeNotifyBackgroundEvent } from "#src/sync/notifications.ts";
import { SessionSseLeader } from "#src/sync/sse-leader.ts";
import {
  getOrCreateSessionStreamStore,
  type QueuedSteerItem,
  type SessionStreamSnapshot,
  type SessionStreamStore,
} from "#src/sync/stream-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import type { UploadedAttachment } from "#src/sync/uploads.ts";

function runBackgroundTask(promise: Promise<unknown>, context: string): void {
  Promise.resolve(promise).catch((error: unknown) => {
    console.error(`[iris] ${context}:`, error);
  });
}

export function useSessionSseBinding(options: {
  readonly sessionId: string;
  readonly afterSeq: number;
  readonly store: SessionStreamStore;
}) {
  const { sessionId, afterSeq, store } = options;
  const initialAfterSeqRef = useRef(afterSeq);
  const runStartedAtRef = useRef<number | null>(null);
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();

  useEffect(() => {
    const repair = startSessionRepair({
      sessionId,
      store,
      trpc,
      client,
      queryClient,
    });
    const startSeq = Math.max(
      initialAfterSeqRef.current,
      store.getSnapshot().stream.highestSeq,
    );
    const invalidate = (...queryKeys: readonly (readonly unknown[])[]) => {
      for (const queryKey of queryKeys) {
        runBackgroundTask(
          queryClient.invalidateQueries({ queryKey }),
          "Failed to invalidate query after SSE event",
        );
      }
    };
    const leader = new SessionSseLeader({
      sessionId,
      afterSeq: startSeq,
      getAfterSeq: () => store.getSnapshot().stream.highestSeq,
      callbacks: {
        onEvent: (evt) => {
          store.pushStreamEvent(evt);
          if (handleInteractiveSseEvent(evt, sessionId)) return;
          if (evt.type === "run_started") {
            runStartedAtRef.current = Date.now();
            return;
          }
          if (evt.type === "session_title_updated") {
            invalidate(
              trpc.sessions.list.queryKey(),
              trpc.sessions.get.queryKey({ sessionId }),
            );
            return;
          }
          if (evt.type === "context_updated") {
            invalidate(trpc.context.inspect.queryKey({ sessionId }));
            return;
          }
          if (evt.type === "run_completed") {
            announceStatus("Iris finished responding.");
            if (evt.followUpPending !== true) repair.replyFinished();
            const startedAt = runStartedAtRef.current;
            runStartedAtRef.current = null;
            if (startedAt !== null && Date.now() - startedAt >= 10_000) {
              maybeNotifyBackgroundEvent({
                title: "Iris finished responding",
                body: "Your long-running task is ready to review.",
                tag: `iris-done-${sessionId}`,
              });
            }
            invalidate(
              trpc.sessions.list.queryKey(),
              trpc.context.inspect.queryKey({ sessionId }),
              trpc.host.billingSummary.queryKey(),
              trpc.brain.listDocs.queryKey(),
              trpc.host.listSkills.queryKey(),
            );
            return;
          }
          if (evt.type === "run_aborted" || evt.type === "run_error") {
            runStartedAtRef.current = null;
            if (evt.type === "run_error") {
              announceStatus(`Iris error: ${evt.errorText}`, "assertive");
              invalidate(trpc.host.billingSummary.queryKey());
            }
            return;
          }
          if (evt.type === "approval_requested") {
            announceStatus(`Approval required: ${evt.summary}`, "assertive");
            maybeNotifyBackgroundEvent({
              title: "Iris needs your approval",
              body: evt.summary,
              tag: "iris-approval",
            });
            invalidate(trpc.approvals.listPending.queryKey());
            return;
          }
          if (evt.type === "approval_resolved") {
            invalidate(
              trpc.approvals.listPending.queryKey(),
              trpc.host.vaultSummary.queryKey(),
            );
          }
        },
        onStateChange: (state) => {
          store.setConnectionState(state);
        },
      },
    });
    leader.start();
    return () => {
      runStartedAtRef.current = null;
      repair.stop();
      leader.stop();
    };
  }, [sessionId, store, queryClient, trpc, client]);
}

export function extractLastUserText(
  branchEntries: ReturnType<typeof resolveActiveBranch>,
): string {
  const lastUserEntry = [...branchEntries]
    .reverse()
    .find((entry) => entry.message.role === "user");
  return (
    lastUserEntry?.message.parts
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("\n") ?? ""
  );
}

export function useQuietElapsed(activeStreamId: string | null): boolean {
  const [quietReadyStreamId, setQuietReadyStreamId] = useState<string | null>(
    null,
  );
  useEffect(() => {
    if (activeStreamId === null) return;
    const timer = setTimeout(() => {
      setQuietReadyStreamId(activeStreamId);
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [activeStreamId]);
  return activeStreamId !== null && quietReadyStreamId === activeStreamId;
}

export function useAutoDrainQueue(options: {
  readonly snapshot: SessionStreamSnapshot;
  readonly sendPending: boolean;
  readonly store: SessionStreamStore;
  readonly onSendQueued: (
    text: string,
    attachments?: readonly UploadedAttachment[],
  ) => void;
}): void {
  const { snapshot, sendPending, store, onSendQueued } = options;
  useEffect(() => {
    if (
      !sendPending &&
      !snapshot.queuePaused &&
      snapshot.stream.activeStreamId === null &&
      snapshot.stream.queuedSteers.length === 0 &&
      snapshot.pendingQueue.length > 0
    ) {
      const next = store.popNextQueuedPrompt();
      if (next !== null) onSendQueued(next.text, next.attachments);
    }
  }, [
    snapshot.stream.activeStreamId,
    snapshot.stream.queuedSteers.length,
    snapshot.queuePaused,
    snapshot.pendingQueue.length,
    sendPending,
    store,
    onSendQueued,
  ]);
}

export function useHostWidgetAction(options: {
  readonly sessionId: string;
  readonly onSendText: (text: string) => void;
}) {
  const { sessionId, onSendText } = options;
  const client = useTRPCClient();
  return useCallback(
    (messageId: string, widgetId: string, action: UiHostAction) => {
      switch (action.kind) {
        case "send": {
          onSendText(action.text);
          break;
        }
        case "copy": {
          runBackgroundTask(
            navigator.clipboard.writeText(action.text),
            "Failed to copy widget value",
          );
          announceStatus("Copied value from widget.");
          break;
        }
        case "persist_state": {
          runBackgroundTask(
            client.sessions.patchUiState.mutate({
              sessionId,
              messageId,
              widgetId,
              patch: action.patch,
            }),
            "Failed to persist widget state",
          );
          break;
        }
        case "request_approval": {
          announceStatus(`Approval requested: ${action.summary}`, "assertive");
          break;
        }
      }
    },
    [client, sessionId, onSendText],
  );
}

export function useChatSurfaceState(options: {
  readonly sessionId: string;
  readonly initialModelId: string;
  readonly initialMessages: readonly IrisMessage[];
  readonly initialHighestSeq: number;
  readonly initialActiveStreamId: string | null;
  readonly initialQueuedSteers: readonly QueuedSteerItem[];
  readonly initialPendingQuestion?: PendingQuestion | null | undefined;
  readonly initialPlan?: SessionPlan | null | undefined;
  readonly initialResearchWorkers?: readonly ResearchWorkerState[] | undefined;
  readonly onNavigateSession: (sessionId: string) => void;
}) {
  const {
    sessionId,
    initialModelId,
    initialMessages,
    initialHighestSeq,
    initialActiveStreamId,
    initialQueuedSteers,
    initialPendingQuestion,
    initialPlan,
    initialResearchWorkers,
    onNavigateSession,
  } = options;
  const trpc = useTRPC();
  const store = useMemo(
    () => getOrCreateSessionStreamStore(sessionId),
    [sessionId],
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const modelsQuery = useQuery(trpc.models.catalog.queryOptions());
  const mutations = useSessionMutations({
    sessionId,
    modelId: initialModelId,
    store,
    onNavigateSession,
  });

  useEffect(() => {
    store.hydrate({
      messages: initialMessages,
      highestSeq: initialHighestSeq,
      activeStreamId: initialActiveStreamId,
      queuedSteers: initialQueuedSteers,
      ...(initialPendingQuestion === undefined
        ? {}
        : { pendingQuestion: initialPendingQuestion }),
      ...(initialPlan === undefined ? {} : { plan: initialPlan }),
      ...(initialResearchWorkers === undefined
        ? {}
        : { researchWorkers: initialResearchWorkers }),
    });
  }, [
    store,
    initialMessages,
    initialHighestSeq,
    initialActiveStreamId,
    initialQueuedSteers,
    initialPendingQuestion,
    initialPlan,
    initialResearchWorkers,
  ]);

  useSessionSseBinding({ sessionId, afterSeq: initialHighestSeq, store });

  const sendQueuedItem = useCallback(
    (text: string, attachments?: readonly UploadedAttachment[]) => {
      mutations.sendMutation.mutate({
        text,
        steer: false,
        ...(attachments === undefined ? {} : { attachments }),
      });
    },
    [mutations.sendMutation],
  );

  useAutoDrainQueue({
    snapshot,
    sendPending: mutations.sendMutation.isPending,
    store,
    onSendQueued: sendQueuedItem,
  });

  return {
    store,
    snapshot,
    models: modelsQuery.data?.models ?? [],
    mutations,
    sendQueuedItem,
  };
}

export function useStopStreamListener(
  activeStreamId: string | null,
  onStop: (streamId: string) => void,
): void {
  useEffect(() => {
    const handleStop = () => {
      if (activeStreamId !== null) onStop(activeStreamId);
    };
    globalThis.addEventListener("iris:stop-active-stream", handleStop);
    return () => {
      globalThis.removeEventListener("iris:stop-active-stream", handleStop);
    };
  }, [activeStreamId, onStop]);
}
