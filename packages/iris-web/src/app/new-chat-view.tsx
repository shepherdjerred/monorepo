import type {
  ResearchMode,
  SessionReasoningEffort,
} from "@shepherdjerred/iris-protocol/sessions";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "#src/features/chat/composer.tsx";
import { useViewportFileDrop } from "#src/features/chat/selection-quote-popover.tsx";
import { WelcomeHero } from "#src/features/chat/welcome/welcome-hero.tsx";
import { pickAvailableModel } from "#src/features/shell/provider-limits.ts";
import { useProviderLimits } from "#src/features/shell/shell-actions-context.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { saveDraft } from "#src/sync/drafts-db.ts";
import {
  dispatchRestoreDraft,
  setComposerExternalBusy,
} from "#src/sync/restore-draft.ts";
import {
  createOptimisticUserMessage,
  getOrCreateSessionStreamStore,
} from "#src/sync/stream-store.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import {
  uploadSessionFile,
  type ComposerAttachment,
  type UploadedAttachment,
} from "#src/sync/uploads.ts";
import { useVisibleClockMs } from "#src/sync/visible-clock.ts";

const EMPTY_QUEUED_STEERS = [] as const;
const EMPTY_PENDING_QUEUE = [] as const;
function noop(): void {
  // Intentional no-op callback for draft composer controls.
}

async function uploadDraftAttachments(
  sessionId: string,
  attachments: readonly ComposerAttachment[],
): Promise<UploadedAttachment[]> {
  if (attachments.length === 0) return [];
  return Promise.all(
    attachments.map((att): Promise<UploadedAttachment> =>
      att.localFile === undefined
        ? Promise.resolve({
            blobRef: att.blobRef,
            name: att.name,
            mediaType: att.mediaType,
            sizeBytes: att.sizeBytes,
          })
        : uploadSessionFile(sessionId, att.localFile),
    ),
  );
}

function revokeLocalPreviews(attachments: readonly ComposerAttachment[]): void {
  for (const att of attachments) {
    if (att.localPreviewUrl !== undefined) {
      URL.revokeObjectURL(att.localPreviewUrl);
    }
  }
}

type CreatedTopicSession = Awaited<
  ReturnType<
    ReturnType<typeof useTRPCClient>["sessions"]["createTopic"]["mutate"]
  >
>;

type LaunchTopicInput = {
  readonly trpc: ReturnType<typeof useTRPC>;
  readonly client: ReturnType<typeof useTRPCClient>;
  readonly queryClient: QueryClient;
  readonly created: CreatedTopicSession;
  readonly reasoningEffort: SessionReasoningEffort;
  readonly researchMode: ResearchMode;
  readonly text: string;
  readonly staged: readonly ComposerAttachment[];
  readonly uploaded: readonly UploadedAttachment[];
};

async function dispatchFirstMessageInBackground(
  input: LaunchTopicInput,
  clientTempId: string,
): Promise<void> {
  const {
    trpc,
    client,
    queryClient,
    created,
    reasoningEffort,
    researchMode,
    text,
    staged,
    uploaded,
  } = input;
  const store = getOrCreateSessionStreamStore(created.id);
  const sessionGetKey = trpc.sessions.get.queryKey({ sessionId: created.id });
  const listKey = trpc.sessions.list.queryKey();
  try {
    const sent = await client.sessions.sendMessage.mutate({
      sessionId: created.id,
      text,
      clientTempId,
      modelId: created.modelId,
      steer: false,
      ...(uploaded.length > 0 ? { attachments: [...uploaded] } : {}),
    });
    revokeLocalPreviews(staged);
    if (sent.userMessage !== null) {
      store.addOptimisticUserMessage(sent.userMessage);
    }
    const nextSeq = sent.userMessage?.seq ?? created.lastSeq;
    queryClient.setQueryData(sessionGetKey, (prev) => {
      if (prev !== undefined && prev.highestSeq > nextSeq) return prev;
      return {
        session: {
          ...created,
          reasoningEffort,
          researchMode,
          activeStreamId: sent.streamId,
          lastSeq: nextSeq,
        },
        messages: sent.userMessage === null ? [] : [sent.userMessage],
        highestSeq: nextSeq,
        queuedSteers: [],
        pendingQuestion: prev?.pendingQuestion ?? null,
        plan: prev?.plan ?? null,
        researchWorkers: prev?.researchWorkers ?? [],
      };
    });
    void queryClient.invalidateQueries({ queryKey: listKey });
  } catch (error) {
    revokeLocalPreviews(staged);
    store.removeOptimisticUserMessage(clientTempId);
    store.setLastRunError(
      error instanceof Error ? error.message : "Failed to send message.",
    );
    queryClient.setQueryData(sessionGetKey, (prev) =>
      prev === undefined
        ? prev
        : {
            ...prev,
            messages: prev.messages.filter((msg) => msg.id !== clientTempId),
          },
    );
    if (text !== "") void saveDraft(created.id, text);
    dispatchRestoreDraft({
      sessionId: created.id,
      text,
      attachments: uploaded,
    });
    announceStatus("Failed to send message — draft restored.", "assertive");
  }
}

function seedAndDispatchFirstMessage(input: LaunchTopicInput): void {
  const {
    trpc,
    queryClient,
    created,
    reasoningEffort,
    researchMode,
    text,
    uploaded,
  } = input;
  const clientTempId = `tmp-${crypto.randomUUID().slice(0, 8)}`;
  const optimisticMsg = createOptimisticUserMessage({
    sessionId: created.id,
    id: clientTempId,
    parentMessageId: null,
    seq: created.lastSeq + 1,
    text,
    attachments: uploaded,
  });
  const store = getOrCreateSessionStreamStore(created.id);
  store.addOptimisticUserMessage(optimisticMsg);
  const sessionGetKey = trpc.sessions.get.queryKey({ sessionId: created.id });
  const listKey = trpc.sessions.list.queryKey();
  queryClient.setQueryData(sessionGetKey, {
    session: {
      ...created,
      reasoningEffort,
      researchMode,
      activeStreamId: null,
      lastSeq: created.lastSeq,
    },
    messages: [optimisticMsg],
    highestSeq: created.lastSeq,
    queuedSteers: [],
    pendingQuestion: null,
    plan: null,
    researchWorkers: [],
  });
  void dispatchFirstMessageInBackground(input, clientTempId);
  void queryClient.invalidateQueries({ queryKey: listKey });
}

export function NewChatView({
  onNavigateSession,
}: {
  readonly onNavigateSession: (
    sessionId: string,
    messageId?: string,
    opts?: { readonly replace?: boolean },
  ) => void;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const drop = useViewportFileDrop();
  const catalogQuery = useQuery({
    ...trpc.models.catalog.queryOptions(),
    staleTime: 60_000,
  });

  const providerLimits = useProviderLimits();
  const models = catalogQuery.data?.models ?? [];
  const defaultModelId =
    catalogQuery.data?.defaultDeepModel ?? models[0]?.id ?? "";
  const availableDefaultModelId =
    pickAvailableModel(models, providerLimits, defaultModelId)?.id ??
    defaultModelId;
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [reasoningEffort, setReasoningEffort] =
    useState<SessionReasoningEffort>("auto");
  const [researchMode, setResearchMode] = useState<ResearchMode>("off");
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [startError, setStartError] = useState<string | null>(null);
  const clockMs = useVisibleClockMs();

  useEffect(() => {
    setComposerExternalBusy("new", starting);
    return () => {
      setComposerExternalBusy("new", false);
    };
  }, [starting]);

  const effectiveModelId = selectedModelId ?? availableDefaultModelId;

  const handleFirstSubmit = useCallback(
    async (text: string, attachments?: readonly ComposerAttachment[]) => {
      const staged = attachments ?? [];
      if (startingRef.current) {
        dispatchRestoreDraft({ sessionId: "new", text, attachments: staged });
        return;
      }
      startingRef.current = true;
      setStarting(true);
      setStartError(null);
      try {
        const created = await client.sessions.createTopic.mutate({
          ephemeral: false,
          ...(effectiveModelId === "" ? {} : { modelId: effectiveModelId }),
        });
        const needsPrefs = reasoningEffort !== "auto" || researchMode !== "off";
        const [, uploaded] = await Promise.all([
          needsPrefs
            ? client.sessions.setPreferences.mutate({
                sessionId: created.id,
                ...(reasoningEffort === "auto" ? {} : { reasoningEffort }),
                ...(researchMode === "off" ? {} : { researchMode }),
              })
            : Promise.resolve(null),
          uploadDraftAttachments(created.id, staged),
        ]);
        seedAndDispatchFirstMessage({
          trpc,
          client,
          queryClient,
          created,
          reasoningEffort,
          researchMode,
          text,
          staged,
          uploaded,
        });
        announceStatus("Started new chat.");
        onNavigateSession(created.id, undefined, { replace: true });
      } catch (error) {
        setStartError(
          error instanceof Error ? error.message : "Could not start chat.",
        );
        dispatchRestoreDraft({ sessionId: "new", text, attachments: staged });
        announceStatus("Could not start chat — draft restored.", "assertive");
        startingRef.current = false;
        setStarting(false);
      }
    },
    [
      client,
      effectiveModelId,
      onNavigateSession,
      queryClient,
      reasoningEffort,
      researchMode,
      trpc,
    ],
  );

  return (
    <main
      className="iris-chat-layout"
      data-empty="true"
      aria-busy={starting}
      {...drop.dragProps}
    >
      {startError === null ? null : (
        <div
          className="iris-error-banner"
          style={{ margin: "0.5rem 1.5rem 0" }}
          role="alert"
        >
          {startError}
        </div>
      )}
      {starting && startError === null ? (
        <div
          className="iris-status-banner"
          style={{ margin: "0.5rem 1.5rem 0" }}
          role="status"
        >
          Starting new chat…
        </div>
      ) : null}
      <div className="iris-transcript-scroll">
        <div className="iris-transcript-inner">
          <WelcomeHero kind="topic" clockMs={clockMs} />
        </div>
      </div>
      {drop.dragActive ? (
        <div className="iris-drop-overlay" aria-live="polite">
          <div className="iris-drop-overlay-card">
            <Upload size={22} aria-hidden="true" />
            <span>Drop files to attach</span>
          </div>
        </div>
      ) : null}
      <Composer
        sessionId="new"
        sessionKind="topic"
        models={models}
        selectedModelId={effectiveModelId}
        reasoningEffort={reasoningEffort}
        researchMode={researchMode}
        isStreaming={false}
        queuedSteers={EMPTY_QUEUED_STEERS}
        pendingQueue={EMPTY_PENDING_QUEUE}
        queuePaused={false}
        lastUserText=""
        quotedText={null}
        quoteNonce={0}
        onClearQuote={noop}
        droppedFilesBatch={drop.droppedBatch}
        onConsumeDroppedFiles={drop.clearDroppedBatch}
        onSelectModel={setSelectedModelId}
        onSelectReasoningEffort={setReasoningEffort}
        onSelectResearchMode={setResearchMode}
        onSubmitPrompt={(text, attachments) => {
          void handleFirstSubmit(text, attachments);
        }}
        onQueuePrompt={noop}
        onSteerPrompt={noop}
        onCancelSteer={noop}
        onRemoveQueued={noop}
        onResumeQueue={noop}
        onStop={noop}
      />
    </main>
  );
}
