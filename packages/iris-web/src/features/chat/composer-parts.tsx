import type { IrisProviderLimits } from "@shepherdjerred/iris-protocol/provider-limits";
import type {
  ModelOption,
  ResearchMode,
  SessionReasoningEffort,
} from "@shepherdjerred/iris-protocol/sessions";
import { ChevronDown, Paperclip, Plus, X } from "lucide-react";
import {
  ComposerSubmitControl,
  ComposerVoiceControl,
} from "#src/features/chat/composer/composer-toolbar-controls.tsx";
import {
  DEFAULT_EFFORT_TIERS,
  EffortPicker,
} from "#src/features/chat/interactive/composer-effort-picker.tsx";
import { ResearchModeControl } from "#src/features/chat/interactive/research-mode-control.tsx";
import type { VoiceRecorderState } from "#src/features/chat/use-voice-recorder.ts";
import {
  MobileAttachControl,
  MobileModelEffortControl,
} from "#src/features/mobile/mobile-composer-chrome.tsx";
import {
  groupModelsByProvider,
  NativeSelectMenu,
  PickerMenu,
  supportsBaseSelect,
} from "#src/features/shell/picker-menu.tsx";
import { isModelBlocked } from "#src/features/shell/provider-limits.ts";
import {
  attachmentUrl,
  isRasterImageMediaType,
  type ComposerAttachment,
} from "#src/sync/uploads.ts";
import type { QueuedPrompt, QueuedSteerItem } from "#src/sync/stream-store.ts";

export type PromptSubmit = (
  text: string,
  attachments?: readonly ComposerAttachment[],
) => void;

export type ComposerProps = {
  readonly sessionId: string;
  readonly sessionKind: "home" | "topic";
  readonly models: readonly ModelOption[];
  readonly selectedModelId: string;
  readonly reasoningEffort: SessionReasoningEffort;
  readonly researchMode: ResearchMode;
  readonly isStreaming: boolean;
  readonly queuedSteers: readonly QueuedSteerItem[];
  readonly pendingQueue: readonly QueuedPrompt[];
  readonly queuePaused: boolean;
  readonly lastUserText: string;
  readonly quotedText: string | null;
  readonly quoteNonce: number;
  readonly onClearQuote: () => void;
  readonly droppedFilesBatch: {
    readonly id: number;
    readonly files: readonly File[];
  } | null;
  readonly onConsumeDroppedFiles: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onSelectReasoningEffort: (effort: SessionReasoningEffort) => void;
  readonly onSelectResearchMode: (mode: ResearchMode) => void;
  readonly onSubmitPrompt: PromptSubmit;
  readonly onQueuePrompt: PromptSubmit;
  readonly onSteerPrompt: PromptSubmit;
  readonly onCancelSteer: (steerId: string) => void;
  readonly onRemoveQueued: (id: string) => void;
  readonly onClearQueue?: (() => void) | undefined;
  readonly onResumeQueue: () => void;
  readonly onStop: () => void;
};

export type PasteChip = {
  readonly id: string;
  readonly label: string;
  readonly text: string;
};

export function resolveComposerPlaceholder(
  sessionKind: "home" | "topic",
  isStreaming: boolean,
  mobile: boolean,
): string {
  if (mobile) return isStreaming ? "Queue next message…" : "Message Iris…";
  if (isStreaming) return "Queue next message (Enter to queue, ⌘↵ to steer)…";
  return sessionKind === "home" ? "Message Home…" : "Reply to Iris…";
}

function DesktopModelPickers(props: {
  readonly models: readonly ModelOption[];
  readonly selectedModelId: string;
  readonly reasoningEffort: SessionReasoningEffort;
  readonly providerLimits?: IrisProviderLimits | undefined;
  readonly onSelectModel: (modelId: string) => void;
  readonly onSelectReasoningEffort: (effort: SessionReasoningEffort) => void;
}) {
  const activeModel = props.models.find((m) => m.id === props.selectedModelId);
  const activeBlocked = isModelBlocked(
    activeModel,
    props.providerLimits,
    props.selectedModelId,
  );
  const modelGroups = groupModelsByProvider(props.models, props.providerLimits);
  const label = activeModel?.displayName ?? props.selectedModelId;
  return (
    <>
      {modelGroups.length === 0 ? null : supportsBaseSelect() ? (
        <NativeSelectMenu
          id="iris-model-select"
          name="model"
          className={
            activeBlocked
              ? "iris-native-select iris-composer-select iris-model-select-blocked"
              : "iris-native-select iris-composer-select"
          }
          ariaLabel={`Model: ${label}${activeBlocked ? " (cap reached)" : ""}`}
          value={props.selectedModelId}
          groups={modelGroups}
          onSelect={props.onSelectModel}
        />
      ) : (
        <PickerMenu
          id="iris-model-select"
          ariaLabel={`Model: ${label}${activeBlocked ? " (cap reached)" : ""}`}
          triggerClassName={
            activeBlocked
              ? "iris-picker-trigger iris-model-select-blocked"
              : "iris-picker-trigger"
          }
          triggerContent={
            <>
              <span className="iris-model-label-text">{label}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </>
          }
          groups={modelGroups}
          value={props.selectedModelId}
          placement="up"
          onSelect={props.onSelectModel}
        />
      )}
      <EffortPicker
        effortTiers={activeModel?.effortTiers ?? DEFAULT_EFFORT_TIERS}
        reasoningEffort={props.reasoningEffort}
        onSelectReasoningEffort={props.onSelectReasoningEffort}
      />
    </>
  );
}

export function ComposerControlsBar(p: {
  readonly isMobile: boolean;
  readonly acceptFiles: string;
  readonly models: readonly ModelOption[];
  readonly selectedModelId: string;
  readonly reasoningEffort: SessionReasoningEffort;
  readonly researchMode: ResearchMode;
  readonly isStreaming: boolean;
  readonly hasContent: boolean;
  readonly uploading: boolean;
  readonly providerLimits?: IrisProviderLimits | undefined;
  readonly providerBlocked: boolean;
  readonly blockedReason?: string | undefined;
  readonly blockedDescriptionId?: string | undefined;
  readonly voice: VoiceRecorderState;
  readonly onPickImage: () => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onScanDocument?: (() => void) | undefined;
  readonly onSelectModel: (modelId: string) => void;
  readonly onSelectReasoningEffort: (effort: SessionReasoningEffort) => void;
  readonly onSelectResearchMode: (mode: ResearchMode) => void;
  readonly onStop: () => void;
  readonly onSteer: () => void;
  readonly onSend: () => void;
}) {
  const showVoice = !p.isMobile || !p.hasContent || p.voice.status !== "idle";
  const showSubmit = !p.isMobile || p.hasContent || p.isStreaming;
  const Picker = p.isMobile ? MobileModelEffortControl : DesktopModelPickers;
  return (
    <div className="iris-composer-bar">
      <div className="iris-composer-left">
        {p.isMobile || p.onScanDocument !== undefined ? (
          <MobileAttachControl
            acceptFiles={p.acceptFiles}
            disabled={p.uploading}
            onUploadFiles={p.onUploadFiles}
            onScanDocument={p.onScanDocument}
          />
        ) : (
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Attach file or media"
            data-iris-tooltip="Attach file or media"
            disabled={p.uploading}
            onClick={p.onPickImage}
          >
            <Plus size={17} aria-hidden="true" />
          </button>
        )}
        <ResearchModeControl
          researchMode={p.researchMode}
          onSelectResearchMode={p.onSelectResearchMode}
        />
      </div>
      <div className="iris-composer-right">
        <Picker
          models={p.models}
          selectedModelId={p.selectedModelId}
          reasoningEffort={p.reasoningEffort}
          providerLimits={p.providerLimits}
          onSelectModel={p.onSelectModel}
          onSelectReasoningEffort={p.onSelectReasoningEffort}
        />
        {showVoice ? <ComposerVoiceControl voice={p.voice} /> : null}
        {showSubmit ? <ComposerSubmitControl {...p} /> : null}
      </div>
    </div>
  );
}

export function AttachmentStrip(p: {
  readonly sessionId: string;
  readonly pasteChips: readonly PasteChip[];
  readonly attachments: readonly ComposerAttachment[];
  readonly onRemovePaste: (id: string) => void;
  readonly onRemoveAttachment: (blobRef: string) => void;
}) {
  if (p.pasteChips.length === 0 && p.attachments.length === 0) return null;
  const items = [
    ...p.attachments.map((a) => ({
      key: a.blobRef,
      label: a.name,
      preview: isRasterImageMediaType(a.mediaType)
        ? (a.localPreviewUrl ?? attachmentUrl(p.sessionId, a.blobRef, a.name))
        : null,
      onRemove: () => {
        p.onRemoveAttachment(a.blobRef);
      },
    })),
    ...p.pasteChips.map((c) => ({
      key: c.id,
      label: c.label,
      preview: null,
      onRemove: () => {
        p.onRemovePaste(c.id);
      },
    })),
  ];
  return (
    <div className="iris-chip-row">
      {items.map((item) => (
        <span key={item.key} className="iris-paste-chip">
          {item.preview === null ? (
            <Paperclip size={13} aria-hidden="true" />
          ) : (
            <img
              src={item.preview}
              alt={item.label}
              className="iris-attachment-thumb"
            />
          )}
          <span>{item.label}</span>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label={`Remove ${item.label}`}
            onClick={item.onRemove}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  );
}
