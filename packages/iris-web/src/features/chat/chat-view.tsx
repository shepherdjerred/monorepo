import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type {
  ModelOption,
  SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "#src/features/chat/composer.tsx";
import {
  ChatInteractiveDock,
  ChatPlanHeader,
} from "#src/features/chat/interactive/interactive-chat-dock.tsx";
import { buildFallbackSessionMeta } from "#src/features/chat/interactive/interactive-helpers.ts";
import {
  ChatLoadingSkeleton,
  MessageList,
} from "#src/features/chat/message-list.tsx";
import {
  SelectionQuotePopover,
  useViewportFileDrop,
} from "#src/features/chat/selection-quote-popover.tsx";
import type { useSessionMutations } from "#src/features/chat/use-session-mutations.ts";
import { computeStatusLabel } from "#src/features/chat/format/chat-status.ts";
import {
  useStopStreamListener,
  extractLastUserText,
  useChatSurfaceState,
  useHostWidgetAction,
  useQuietElapsed,
} from "#src/features/chat/use-session-stream.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { IosRunControl } from "#src/features/mobile/ios-run-control.tsx";
import { useIsCoarsePointer } from "#src/features/mobile/mobile-hooks.ts";
import {
  useScreenWakeLock,
  useTranscriptKeyboardDismiss,
} from "#src/features/mobile/use-pwa-native.ts";
import {
  getOrCreateSessionStreamStore,
  hasCachedSession,
  type QueuedSteerItem,
  type SessionStreamSnapshot,
  type SessionStreamStore,
} from "#src/sync/stream-store.ts";
import {
  useMessageJump,
  useStableBranchEntries,
} from "#src/sync/transcript-scroll.ts";
import { useTRPC } from "#src/sync/trpc.ts";
import type { UploadedAttachment } from "#src/sync/uploads.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

const EMPTY_LIVE_TOOL_TAIL: Readonly<Record<string, string>> = {};
const EMPTY_MODELS: readonly ModelOption[] = [];

type StreamData = SessionStreamSnapshot["stream"];
type LoadedSessionData = {
  readonly session: SessionMeta;
  readonly messages: readonly IrisMessage[];
  readonly highestSeq: number;
  readonly queuedSteers: readonly QueuedSteerItem[];
  readonly pendingQuestion?: StreamData["pendingQuestion"] | undefined;
  readonly plan?: StreamData["plan"] | undefined;
  readonly researchWorkers?: StreamData["researchWorkers"] | undefined;
};

function ChatBanners(p: {
  readonly staleNotice: boolean;
  readonly archivedAt: string | null;
  readonly unarchivePending: boolean;
  readonly lastRunError: string | null;
  readonly onUnarchive: () => void;
}) {
  const s = { margin: "0.5rem 1.5rem 0" };
  return (
    <>
      {p.staleNotice && (
        <div className="iris-status-banner" style={s}>
          Showing cached messages; refresh failed.
        </div>
      )}
      {p.archivedAt !== null && (
        <div className="iris-status-banner iris-archived-banner" style={s}>
          <span>
            This chat is archived. Sending a message restores it automatically.
          </span>
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            disabled={p.unarchivePending}
            onClick={p.onUnarchive}
          >
            Unarchive
          </button>
        </div>
      )}
      {p.lastRunError !== null && (
        <div className="iris-error-banner" style={s} role="alert">
          {p.lastRunError}
        </div>
      )}
    </>
  );
}
function useSurfaceActions(
  liveRef: {
    readonly current: {
      readonly mutations: ReturnType<typeof useSessionMutations>;
      readonly branchEntries: readonly ActiveBranchEntry[];
      readonly highestSeq: number;
    };
  },
  store: SessionStreamStore,
) {
  return useMemo(() => {
    const mut = () => liveRef.current.mutations;
    const sendMsg = (
      text: string,
      steer: boolean,
      att?: readonly UploadedAttachment[],
      parent?: string | null,
    ) => {
      mut().sendMutation.mutate({
        text,
        steer,
        ...(parent === undefined ? {} : { parentMessageId: parent }),
        ...(att !== undefined && att.length > 0 ? { attachments: att } : {}),
      });
    };
    return {
      sendMsg,
      sendText: (text: string) => {
        sendMsg(text, false);
      },
      rowCallbacks: {
        onSelectBranch: (p: string, id: string) => {
          store.selectBranch(p, id);
        },
        onEditMessage: (
          p: string | null,
          t: string,
          a: readonly UploadedAttachment[],
        ) => {
          sendMsg(t, false, a, p);
        },
        onRegenerate: (userMessageId: string, modelId?: string) => {
          const extra = modelId === undefined ? {} : { modelId };
          mut().regenerateMutation.mutate({ userMessageId, ...extra });
        },
        onForkTopic: (upToMessageId: string) => {
          mut().forkTopicMutation.mutate({ upToMessageId });
        },
        onMarkUnread: (seq: number) => {
          const n = liveRef.current.branchEntries.filter(
            (e) => e.message.role !== "system" && (e.message.seq ?? 0) > seq,
          ).length;
          mut().markReadMutation.mutate({ seq, unreadCount: Math.max(1, n) });
          announceStatus("Marked unread.");
        },
        onMarkRead: () => {
          const seq = liveRef.current.highestSeq;
          mut().markReadMutation.mutate({ seq, unreadCount: 0 });
          announceStatus("Marked read.");
        },
      },
    };
  }, [liveRef, store]);
}
function ChatSurface(props: {
  readonly data: LoadedSessionData;
  readonly highlightMessageId?: string | undefined;
  readonly staleNotice: boolean;
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
}) {
  const { session } = props.data;
  const mainRef = useRef<HTMLElement>(null);
  const drop = useViewportFileDrop();
  const [quote, setQuote] = useState<{ nonce: number; text: string } | null>(
    null,
  );
  const { store, snapshot, models, mutations } = useChatSurfaceState({
    sessionId: session.id,
    initialModelId: session.modelId,
    initialMessages: props.data.messages,
    initialHighestSeq: props.data.highestSeq,
    initialActiveStreamId: session.activeStreamId,
    initialQueuedSteers: props.data.queuedSteers,
    initialPendingQuestion: props.data.pendingQuestion,
    initialPlan: props.data.plan,
    initialResearchWorkers: props.data.researchWorkers,
    onNavigateSession: props.onNavigateSession,
  });
  const { stream } = snapshot;
  const { activeStreamId, activeMessageId } = stream;
  const isCoarsePointer = useIsCoarsePointer();
  useScreenWakeLock(
    activeStreamId !== null ||
      stream.researchWorkers.some((w) => w.status === "running"),
  );
  useTranscriptKeyboardDismiss(mainRef, isCoarsePointer);
  const quietElapsed = useQuietElapsed(activeStreamId);
  useStopStreamListener(activeStreamId, mutations.stopMutation.mutate);
  const branchEntries = useStableBranchEntries(
    stream.messages,
    snapshot.selectedBranches,
  );
  const hi = props.highlightMessageId;
  const highlightIndex =
    hi === undefined ? -1 : branchEntries.findIndex((i) => i.message.id === hi);
  const activeHighlightId = useMessageJump(
    mainRef,
    hi !== undefined && highlightIndex >= 0 ? `${session.id}\0${hi}` : null,
  );
  const handleQuote = useCallback((text: string) => {
    setQuote((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, text }));
  }, []);
  const liveRef = useLatestRef({
    mutations,
    branchEntries,
    highestSeq: Math.max(props.data.highestSeq, stream.highestSeq),
  });
  const actions = useSurfaceActions(liveRef, store);
  const onHostAction = useHostWidgetAction({
    sessionId: session.id,
    onSendText: actions.sendText,
  });
  const stableModels = models.length === 0 ? EMPTY_MODELS : models;
  return (
    <main
      ref={mainRef}
      className="iris-chat-layout"
      data-empty={
        activeStreamId === null && branchEntries.length === 0 ? "true" : "false"
      }
      {...drop.dragProps}
    >
      <ChatBanners
        staleNotice={props.staleNotice}
        archivedAt={session.archivedAt}
        unarchivePending={mutations.unarchiveMutation.isPending}
        lastRunError={snapshot.lastRunError}
        onUnarchive={() => {
          mutations.unarchiveMutation.mutate();
        }}
      />
      <ChatPlanHeader
        sessionId={session.id}
        plan={stream.plan}
        researchWorkers={stream.researchWorkers}
      />
      <MessageList
        entries={branchEntries}
        sessionId={session.id}
        sessionKind={session.kind}
        highlightIndex={highlightIndex}
        activeHighlightId={activeHighlightId}
        lastReadSeq={session.lastReadSeq}
        unreadCount={session.unreadCount}
        liveToolTail={
          activeStreamId === null ? EMPTY_LIVE_TOOL_TAIL : stream.liveToolOutput
        }
        models={stableModels}
        isStreaming={activeStreamId !== null}
        statusIndicator={computeStatusLabel(snapshot, quietElapsed)}
        onQuoteMessage={handleQuote}
        onHostAction={onHostAction}
        {...actions.rowCallbacks}
      />
      <SelectionQuotePopover containerRef={mainRef} onQuote={handleQuote} />
      {drop.dragActive ? (
        <div className="iris-drop-overlay" aria-live="polite">
          <div className="iris-drop-overlay-card">
            <Upload size={22} aria-hidden="true" />
            <span>Drop files to attach</span>
          </div>
        </div>
      ) : null}
      <ChatInteractiveDock
        sessionId={session.id}
        question={stream.pendingQuestion}
        plan={stream.plan}
      />
      <IosRunControl sessionId={session.id} messageId={activeMessageId} />
      <Composer
        sessionId={session.id}
        sessionKind={session.kind}
        models={stableModels}
        selectedModelId={session.modelId}
        reasoningEffort={session.reasoningEffort}
        researchMode={session.researchMode}
        isStreaming={activeStreamId !== null}
        queuedSteers={stream.queuedSteers}
        pendingQueue={snapshot.pendingQueue}
        queuePaused={snapshot.queuePaused}
        lastUserText={extractLastUserText(branchEntries)}
        quotedText={quote?.text ?? null}
        quoteNonce={quote?.nonce ?? 0}
        onClearQuote={() => {
          setQuote(null);
        }}
        droppedFilesBatch={drop.droppedBatch}
        onConsumeDroppedFiles={drop.clearDroppedBatch}
        onSelectModel={mutations.setModelMutation.mutate}
        onSelectReasoningEffort={(reasoningEffort) => {
          mutations.setPreferencesMutation.mutate({ reasoningEffort });
        }}
        onSelectResearchMode={(researchMode) => {
          mutations.setPreferencesMutation.mutate({ researchMode });
        }}
        onSubmitPrompt={(t, a) => {
          actions.sendMsg(t, false, a);
        }}
        onQueuePrompt={(t, a) => {
          store.enqueuePrompt(t, a);
        }}
        onSteerPrompt={(t, a) => {
          actions.sendMsg(t, true, a);
        }}
        onCancelSteer={mutations.cancelSteerMutation.mutate}
        onRemoveQueued={(id) => {
          store.removeQueuedPrompt(id);
        }}
        onResumeQueue={() => {
          store.resumeQueue();
        }}
        onStop={() => {
          if (activeStreamId !== null)
            mutations.stopMutation.mutate(activeStreamId);
        }}
      />
    </main>
  );
}
export function ChatView(props: {
  readonly sessionId: string;
  readonly highlightMessageId?: string | undefined;
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
  readonly onSessionTitle: (title: string) => void;
}) {
  const { sessionId, onSessionTitle } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const sessionQuery = useQuery(trpc.sessions.get.queryOptions({ sessionId }));
  const listedSession = queryClient
    .getQueryData(trpc.sessions.list.queryKey())
    ?.find((item) => item.id === sessionId);
  const cachedData = useMemo((): LoadedSessionData | null => {
    if (sessionQuery.data !== undefined || !hasCachedSession(sessionId))
      return null;
    const snap = getOrCreateSessionStreamStore(sessionId).getSnapshot();
    if (snap.stream.messages.length === 0) return null;
    const session = listedSession ?? buildFallbackSessionMeta(sessionId, snap);
    return { ...snap.stream, session };
  }, [sessionId, sessionQuery.data, listedSession]);
  useEffect(() => {
    const session = sessionQuery.data?.session ?? listedSession;
    if (session !== undefined)
      onSessionTitle(session.kind === "home" ? "Home" : session.title);
  }, [sessionQuery.data, listedSession, onSessionTitle]);
  const sessionLoaded = Loaded.fromQuery({
    data: sessionQuery.data ?? cachedData ?? undefined,
    error: sessionQuery.error,
    isFetching: sessionQuery.isFetching,
  });
  return (
    <LoadingBlock
      key={sessionId}
      values={{ sessionData: sessionLoaded }}
      delayMs={0}
      minDurationMs={0}
      fallback={<ChatLoadingSkeleton />}
      renderError={(errors) => (
        <main className="iris-chat-layout" data-empty="true">
          <div className="iris-hero">
            <div className="iris-error-banner" role="alert">
              Could not load session ({errors.length} error
              {errors.length === 1 ? "" : "s"}).
            </div>
          </div>
        </main>
      )}
    >
      {({ sessionData }, meta) => (
        <ChatSurface
          key={sessionData.session.id}
          data={sessionData}
          highlightMessageId={props.highlightMessageId}
          staleNotice={meta.errors.length > 0}
          onNavigateSession={props.onNavigateSession}
        />
      )}
    </LoadingBlock>
  );
}
