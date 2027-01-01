import { Activity } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ComposerEditorBox } from "#src/features/chat/composer/composer-editor-box.tsx";
import type {
  ComposerProps,
  PasteChip,
} from "#src/features/chat/composer-parts.tsx";
import { PendingApprovalBar } from "#src/features/chat/pending-approval-bar.tsx";
import {
  buildComposerPayload,
  ComposerErrorBanners,
  mergeAttachments,
  mergeDraftText,
  PendingQueueStrip,
  STEER_FILES_PLACEHOLDER,
  useSteerAttachmentMemory,
  useVoiceEscapeCancel,
} from "#src/features/chat/pending-queue-strip.tsx";
import { formatQuotedMarkdown } from "#src/features/chat/selection-quote-popover.tsx";
import { useSlashComposerMenu } from "#src/features/chat/slash-command-menu.tsx";
import {
  useComposerDraft,
  useFileUploads,
} from "#src/features/chat/use-session-mutations.ts";
import { useVoiceRecorder } from "#src/features/chat/use-voice-recorder.ts";
import { ProviderBudgetBanner } from "#src/features/chat/welcome/provider-budget-banner.tsx";
import {
  useIsCoarsePointer,
  useIsMobileViewport,
} from "#src/features/mobile/mobile-hooks.ts";
import { deriveComposerBudgetNotice } from "#src/features/shell/provider-limits.ts";
import {
  useHeartbeatLive,
  useOpenUsage,
  useProviderLimits,
} from "#src/features/shell/shell-actions-context.tsx";
import { triggerHaptic } from "#src/sync/ios-bridge.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

function ComposerHeartbeatBanner({
  sessionKind,
}: {
  readonly sessionKind: "home" | "topic";
}) {
  const heartbeatLive = useHeartbeatLive();
  if (sessionKind !== "home" || !heartbeatLive.running) return null;
  return (
    <div className="iris-hb-home-status" role="status">
      <Activity size={13} className="iris-hb-pulse" aria-hidden="true" />
      <span>
        {heartbeatLive.trigger === "manual"
          ? "Running manual heartbeat check…"
          : "Heartbeat check running…"}
      </span>
    </div>
  );
}

export function Composer(props: ComposerProps) {
  const { sessionId, isStreaming, quotedText, quoteNonce, queuedSteers } =
    props;
  const providerLimits = useProviderLimits();
  const openUsage = useOpenUsage();
  const budgetDescId = useId();
  const [dismissedWarningKey, setDismissedWarningKey] = useState<string | null>(
    null,
  );
  const selectedModel = props.models.find(
    (m) => m.id === props.selectedModelId,
  );
  const budgetNotice = deriveComposerBudgetNotice({
    selectedModel,
    selectedModelId: props.selectedModelId,
    defaultDeepModelId: "gpt-6.2-sol",
    models: props.models,
    limits: providerLimits,
  });
  const providerBlocked = budgetNotice?.kind === "blocked";
  const blockedReason =
    budgetNotice?.kind === "blocked"
      ? `${budgetNotice.title}${budgetNotice.allBlocked ? "" : " — switch model to send"}`
      : undefined;
  const isCoarsePointer = useIsCoarsePointer();
  const isMobile = useIsMobileViewport();
  const { text, updateDraft } = useComposerDraft(sessionId);
  const uploads = useFileUploads(sessionId);
  const { setAttachments } = uploads;
  const [pasteChips, setPasteChips] = useState<readonly PasteChip[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useLatestRef(text);
  const lastBatchIdRef = useRef(0);
  const lastCompEndRef = useRef<number | null>(null);
  const steerAtts = useSteerAttachmentMemory(sessionId, queuedSteers.length);
  const focusTextarea = () => textareaRef.current?.focus();
  const voice = useVoiceRecorder({
    onTranscript: (t) => {
      const c = textRef.current;
      updateDraft(`${c}${c === "" || /\s$/u.test(c) ? "" : " "}${t}`);
      focusTextarea();
    },
  });
  useVoiceEscapeCancel(voice.status, voice.cancel);
  const slash = useSlashComposerMenu({
    text,
    isStreaming,
    onUpdateDraft: updateDraft,
    onFocusInput: focusTextarea,
    onSubmitPrompt: props.onSubmitPrompt,
    onQueuePrompt: props.onQueuePrompt,
  });
  const { droppedFilesBatch: batch, onConsumeDroppedFiles } = props;
  useEffect(() => {
    if (quotedText !== null && quoteNonce > 0) textareaRef.current?.focus();
  }, [quoteNonce, quotedText]);
  useEffect(() => {
    if (batch === null || batch.id === lastBatchIdRef.current) return;
    lastBatchIdRef.current = batch.id;
    void uploads.uploadFiles(batch.files);
    onConsumeDroppedFiles();
  }, [batch, uploads, onConsumeDroppedFiles]);
  const payload = buildComposerPayload(
    formatQuotedMarkdown(quotedText),
    pasteChips.map((c) => c.text),
    text,
  );
  const hasContent = payload !== "" || uploads.attachments.length > 0;
  const dispatchPrompt = (steer: boolean) => {
    if (!hasContent) return;
    if (providerBlocked && !(isStreaming && steer)) return;
    triggerHaptic("light");
    const attached = uploads.attachments;
    updateDraft("");
    setPasteChips([]);
    uploads.setAttachments([]);
    props.onClearQuote();
    if (isCoarsePointer || isMobile) textareaRef.current?.blur();
    if (!isStreaming) props.onSubmitPrompt(payload, attached);
    else if (steer) {
      steerAtts.remember(payload, attached);
      props.onSteerPrompt(payload, attached);
    } else props.onQueuePrompt(payload, attached);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const ime =
      event.nativeEvent.isComposing ||
      (lastCompEndRef.current !== null &&
        Math.abs(event.timeStamp - lastCompEndRef.current) < 50);
    if (slash.handleKeyDown(event, ime)) return;
    if (text === "" && props.lastUserText !== "" && event.key === "ArrowUp") {
      event.preventDefault();
      updateDraft(props.lastUserText);
      return;
    }
    if (event.key !== "Enter") return;
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      if (!ime) dispatchPrompt(true);
    } else if (!isCoarsePointer && !event.shiftKey) {
      event.preventDefault();
      if (!ime) dispatchPrompt(false);
    }
  };
  return (
    <div className="iris-composer-dock">
      <div className="iris-composer-shell">
        <PendingApprovalBar sessionId={sessionId} />
        <PendingQueueStrip
          queuedSteers={props.queuedSteers}
          pendingQueue={props.pendingQueue}
          queuePaused={props.queuePaused}
          onResumeQueue={props.onResumeQueue}
          onRemoveQueued={props.onRemoveQueued}
          onClearAll={props.onClearQueue}
          onCancelSteer={(steerId) => {
            const found = queuedSteers.find((s) => s.id === steerId);
            if (found !== undefined) steerAtts.take(found.text);
            props.onCancelSteer(steerId);
          }}
          onEditSteer={(steer) => {
            props.onCancelSteer(steer.id);
            const restored = steerAtts.take(steer.text);
            setAttachments((p) => mergeAttachments(p, restored));
            const isFilesOnly =
              restored !== undefined && steer.text === STEER_FILES_PLACEHOLDER;
            updateDraft(
              mergeDraftText(isFilesOnly ? "" : steer.text, textRef.current),
            );
            focusTextarea();
          }}
          onEditQueued={(item) => {
            props.onRemoveQueued(item.id);
            updateDraft(mergeDraftText(item.text, textRef.current));
            setAttachments((p) => mergeAttachments(p, item.attachments));
            focusTextarea();
          }}
          onSteerQueued={(item) => {
            props.onRemoveQueued(item.id);
            steerAtts.remember(item.text, item.attachments);
            props.onSteerPrompt(item.text, item.attachments);
          }}
        />
        <ComposerErrorBanners
          uploadError={uploads.uploadError}
          voiceError={voice.error}
          onClearVoiceError={voice.clearError}
        />
        <ComposerHeartbeatBanner sessionKind={props.sessionKind} />
        <ProviderBudgetBanner
          notice={budgetNotice}
          dismissedKey={dismissedWarningKey}
          descriptionId={budgetDescId}
          onDismiss={setDismissedWarningKey}
          onSwitchModel={props.onSelectModel}
          onOpenBudget={() => {
            openUsage({ expandGlobal: true });
          }}
        />
        <ComposerEditorBox
          props={props}
          slash={slash}
          uploads={uploads}
          voice={voice}
          providerLimits={providerLimits}
          providerBlocked={providerBlocked}
          blockedReason={blockedReason}
          blockedDescriptionId={providerBlocked ? budgetDescId : undefined}
          isCoarsePointer={isCoarsePointer}
          isMobile={isMobile}
          text={text}
          pasteChips={pasteChips}
          hasContent={hasContent}
          textareaRef={textareaRef}
          onCompositionEnd={(ts) => {
            lastCompEndRef.current = ts;
          }}
          updateDraft={updateDraft}
          onKeyDown={handleKeyDown}
          setPasteChips={setPasteChips}
          onDispatch={dispatchPrompt}
        />
      </div>
    </div>
  );
}
