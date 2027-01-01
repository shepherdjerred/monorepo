import type { IrisProviderLimits } from "@shepherdjerred/iris-protocol/provider-limits";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  useId,
  useRef,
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
import {
  ACCEPT_FILES,
  mergeAttachments,
} from "#src/features/chat/pending-queue-strip.tsx";
import {
  ComposerQuoteChip,
  extractClipboardFiles,
  maybeBuildPasteChip,
} from "#src/features/chat/selection-quote-popover.tsx";
import {
  SlashCommandMenu,
  type useSlashComposerMenu,
} from "#src/features/chat/slash-command-menu.tsx";
import type { useFileUploads } from "#src/features/chat/use-session-mutations.ts";
import type { VoiceRecorderState } from "#src/features/chat/use-voice-recorder.ts";
import { useMobileComposerExpanded } from "#src/features/mobile/mobile-hooks.ts";
import { useComposerKeyboardSwipeDismiss } from "#src/features/mobile/use-sheet-drag.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import {
  isIrisApp,
  scanDocument,
  supportsNativeAction,
} from "#src/sync/ios-bridge.ts";
import { pushToast } from "#src/sync/toast-store.ts";

type EditorBoxProps = {
  readonly props: ComposerProps;
  readonly slash: ReturnType<typeof useSlashComposerMenu>;
  readonly uploads: ReturnType<typeof useFileUploads>;
  readonly voice: VoiceRecorderState;
  readonly providerLimits: IrisProviderLimits | undefined;
  readonly providerBlocked: boolean;
  readonly blockedReason: string | undefined;
  readonly blockedDescriptionId: string | undefined;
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

export function ComposerEditorBox(box: EditorBoxProps) {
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
          aria-expanded={slash.open}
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
          providerLimits={box.providerLimits}
          providerBlocked={box.providerBlocked}
          blockedReason={box.blockedReason}
          blockedDescriptionId={box.blockedDescriptionId}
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
            if (
              hasContent &&
              !uploads.uploading &&
              !scan.isPending &&
              !box.providerBlocked
            ) {
              box.onDispatch(false);
            }
          }}
        />
      </div>
    </div>
  );
}
