import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  AttachmentStrip,
  ComposerControlsBar,
  resolveComposerPlaceholder,
  type ComposerProps,
  type PasteChip,
} from "#src/features/chat/composer-parts.tsx";
import { PendingApprovalBar } from "#src/features/chat/pending-approval-bar.tsx";
import {
  ACCEPT_FILES,
  buildComposerPayload,
  ComposerErrorBanners,
  mergeAttachments,
  mergeDraftText,
  PendingQueueStrip,
  STEER_FILES_PLACEHOLDER,
  useSteerAttachmentMemory,
  useVoiceEscapeCancel,
} from "#src/features/chat/pending-queue-strip.tsx";
import {
  ComposerQuoteChip,
  extractClipboardFiles,
  formatQuotedMarkdown,
  maybeBuildPasteChip,
} from "#src/features/chat/selection-quote-popover.tsx";
import {
  SlashCommandMenu,
  useSlashComposerMenu,
} from "#src/features/chat/slash-command-menu.tsx";
import {
  useComposerDraft,
  useFileUploads,
} from "#src/features/chat/use-session-mutations.ts";
import {
  useVoiceRecorder,
  type VoiceRecorderState,
} from "#src/features/chat/use-voice-recorder.ts";
import { triggerHaptic } from "#src/features/mobile/haptics.ts";
import {
  useIsCoarsePointer,
  useIsMobileViewport,
  useMobileComposerExpanded,
} from "#src/features/mobile/mobile-hooks.ts";
import { useComposerKeyboardSwipeDismiss } from "#src/features/mobile/use-sheet-drag.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  isIrisApp,
  scanDocument,
  supportsNativeAction,
} from "#src/sync/ios-bridge.ts";
import { pushToast } from "#src/sync/toast-store.ts";
import { announceStatus } from "#src/sync/announcer.ts";

type EditorBoxProps = {
  readonly props: ComposerProps;
  readonly slash: ReturnType<typeof useSlashComposerMenu>;
  readonly uploads: ReturnType<typeof useFileUploads>;
  readonly voice: VoiceRecorderState;
  readonly isCoarsePointer: boolean;
  readonly isMobile: boolean;
  readonly text: string;
  readonly pasteChips: readonly PasteChip[];
  readonly hasContent: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onCompositionEnd: (ts: number) => void;
  readonly updateDraft: (next: string) => void;
  readonly onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly setPasteChips: Dispatch<SetStateAction<readonly PasteChip[]>>;
  readonly onDispatch: (steer: boolean) => void;
};

function ComposerEditorBox(box: EditorBoxProps) {
  const { props, slash, uploads, textareaRef, isMobile, hasContent } = box;
  const scanCapability = useQuery({
    queryKey: ["iris-ios", "can-scan-document"],
    queryFn: () => supportsNativeAction("canScanDocument"),
    enabled: isIrisApp(),
    staleTime: Infinity,
  });
  const scan = useMutation({
    mutationFn: () => scanDocument(props.sessionId),
    onSuccess: (attachment) => {
      if (attachment === null) return;
      uploads.setAttachments((previous) =>
        mergeAttachments(previous, [attachment]),
      );
      announceStatus("Scanned document attached to the draft.");
    },
    onError: () => {
      pushToast({
        message: "Could not attach the scanned document.",
        tone: "danger",
      });
    },
  });
  const slashMenuId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mobile = useMobileComposerExpanded({
    isMobile,
    hasContent,
    isStreaming: props.isStreaming,
    voiceActive: box.voice.status !== "idle",
    hasAttachments: uploads.attachments.length > 0,
    hasPasteChips: box.pasteChips.length > 0,
    hasQuote: props.quotedText !== null,
  });
  const swipeProps = useComposerKeyboardSwipeDismiss(
    textareaRef,
    isMobile || box.isCoarsePointer,
  );
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractClipboardFiles(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      void uploads.uploadFiles(files);
      return;
    }
    const chip = maybeBuildPasteChip(event.clipboardData.getData("text"));
    if (chip === null) return;
    event.preventDefault();
    box.setPasteChips((prev) => [...prev, chip]);
  };
  const activeDescendant =
    slash.open && slash.activeItem !== undefined
      ? `${slashMenuId}-${slash.activeItem.id}`
      : undefined;
  return (
    <div className="iris-composer-anchor">
      {slash.open ? (
        <SlashCommandMenu
          menuId={slashMenuId}
          items={slash.items}
          activeIndex={slash.clampedIndex}
          onHoverIndex={slash.setActiveIndex}
          onSelect={slash.selectItem}
        />
      ) : null}
      <div
        className="iris-composer-box"
        data-mobile-composer={String(isMobile)}
        data-expanded={String(mobile.expanded)}
        data-has-content={String(hasContent)}
        {...swipeProps}
      >
        <input
          ref={fileInputRef}
          type="file"
          aria-label="Attach files"
          accept={ACCEPT_FILES}
          multiple
          className="visually-hidden"
          onChange={(e) => {
            void uploads.uploadFiles(e.target.files ? [...e.target.files] : []);
            e.target.value = "";
          }}
        />
        <ComposerQuoteChip
          quotedText={props.quotedText}
          onClear={props.onClearQuote}
        />
        <AttachmentStrip
          sessionId={props.sessionId}
          pasteChips={box.pasteChips}
          attachments={uploads.attachments}
          onRemovePaste={(id) => {
            box.setPasteChips((prev) => prev.filter((c) => c.id !== id));
          }}
          onRemoveAttachment={uploads.removeAttachment}
        />
        <label htmlFor="iris-composer-input" className="visually-hidden">
          Message Iris
        </label>
        <textarea
          id="iris-composer-input"
          ref={textareaRef}
          className="iris-composer-textarea"
          rows={1}
          enterKeyHint={box.isCoarsePointer ? "enter" : "send"}
          aria-autocomplete="list"
          aria-controls={slash.open ? slashMenuId : undefined}
          aria-activedescendant={activeDescendant}
          placeholder={resolveComposerPlaceholder(
            props.sessionKind,
            props.isStreaming,
            isMobile,
          )}
          value={box.text}
          onFocus={mobile.onFocus}
          onBlur={mobile.onBlur}
          onChange={(e) => {
            slash.reset();
            box.updateDraft(e.target.value);
          }}
          onCompositionEnd={(e) => {
            box.onCompositionEnd(e.timeStamp);
          }}
          onKeyDown={box.onKeyDown}
          onPaste={handlePaste}
        />
        <ComposerControlsBar
          isMobile={isMobile}
          acceptFiles={ACCEPT_FILES}
          models={props.models}
          selectedModelId={props.selectedModelId}
          reasoningEffort={props.reasoningEffort}
          researchMode={props.researchMode}
          isStreaming={props.isStreaming}
          hasContent={hasContent}
          uploading={uploads.uploading || scan.isPending}
          voice={box.voice}
          onPickImage={() => fileInputRef.current?.click()}
          onUploadFiles={(files) => void uploads.uploadFiles(files)}
          onScanDocument={
            scanCapability.data === true
              ? () => {
                  scan.mutate();
                }
              : undefined
          }
          onSelectModel={props.onSelectModel}
          onSelectReasoningEffort={props.onSelectReasoningEffort}
          onSelectResearchMode={props.onSelectResearchMode}
          onStop={() => {
            props.onStop();
            textareaRef.current?.focus();
          }}
          onSteer={() => {
            box.onDispatch(true);
          }}
          onSend={() => {
            if (hasContent && !uploads.uploading && !scan.isPending)
              box.onDispatch(false);
          }}
        />
      </div>
    </div>
  );
}
export function Composer(props: ComposerProps) {
  const { sessionId, isStreaming, quotedText, quoteNonce, queuedSteers } =
    props;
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
        <ComposerEditorBox
          props={props}
          slash={slash}
          uploads={uploads}
          voice={voice}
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
