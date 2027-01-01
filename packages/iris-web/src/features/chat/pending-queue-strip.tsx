import { Play, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { VoiceRecorderStatus } from "#src/features/chat/use-voice-recorder.ts";
import type { QueuedPrompt, QueuedSteerItem } from "#src/sync/stream-store.ts";
import type { ComposerAttachment } from "#src/sync/uploads.ts";

export const ACCEPT_FILES =
  "image/*,video/mp4,video/webm,video/quicktime,audio/*,.pdf,.txt,.md,.csv,.tsv,.json,.yaml,.yml,.zip";
export const STEER_FILES_PLACEHOLDER = "(attached files)";

function steerAttachmentKey(text: string): string {
  const trimmed = text.trim();
  return trimmed === "" ? STEER_FILES_PLACEHOLDER : trimmed;
}

export function mergeDraftText(edited: string, current: string): string {
  if (edited.trim() === "") return current;
  if (current.trim() === "") return edited;
  return `${edited}\n\n${current}`;
}

export function mergeAttachments(
  prev: readonly ComposerAttachment[],
  incoming: readonly ComposerAttachment[] | undefined,
): readonly ComposerAttachment[] {
  if (incoming === undefined || incoming.length === 0) return prev;
  const existing = new Set(prev.map((a) => a.blobRef));
  return [...incoming.filter((a) => !existing.has(a.blobRef)), ...prev];
}

export function useSteerAttachmentMemory(
  sessionId: string,
  queuedSteerCount: number,
) {
  const mapRef = useRef<Map<string, (readonly ComposerAttachment[])[]>>(
    new Map(),
  );
  useEffect(() => {
    mapRef.current.clear();
  }, [sessionId]);
  useEffect(() => {
    if (queuedSteerCount === 0) mapRef.current.clear();
  }, [queuedSteerCount]);

  return {
    remember: (
      steerText: string,
      atts: readonly ComposerAttachment[] | undefined,
    ) => {
      if (atts === undefined || atts.length === 0) return;
      const key = steerAttachmentKey(steerText);
      const list = mapRef.current.get(key) ?? [];
      list.push([...atts]);
      mapRef.current.set(key, list);
    },
    take: (steerText: string): readonly ComposerAttachment[] | undefined => {
      const key = steerAttachmentKey(steerText);
      const list = mapRef.current.get(key);
      if (list === undefined || list.length === 0) return undefined;
      const next = list.shift();
      if (list.length === 0) mapRef.current.delete(key);
      return next;
    },
  };
}

export function useVoiceEscapeCancel(
  status: VoiceRecorderStatus,
  cancel: () => void,
) {
  useEffect(() => {
    if (status !== "recording" && status !== "transcribing") return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog:modal") !== null) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    globalThis.addEventListener("keydown", onEscape, true);
    return () => {
      globalThis.removeEventListener("keydown", onEscape, true);
    };
  }, [status, cancel]);
}

export function buildComposerPayload(
  quotedMarkdown: string | null,
  pasteTexts: readonly string[],
  draftText: string,
): string {
  return [quotedMarkdown ?? "", ...pasteTexts, draftText.trim()]
    .filter((piece) => piece !== "")
    .join("\n\n");
}

export function ComposerErrorBanners({
  uploadError,
  voiceError,
  onClearVoiceError,
}: {
  readonly uploadError: string | null;
  readonly voiceError: string | null;
  readonly onClearVoiceError: () => void;
}) {
  return (
    <>
      {uploadError === null ? null : (
        <div className="iris-error-banner" role="alert">
          {uploadError}
        </div>
      )}
      {voiceError === null ? null : (
        <div
          className="iris-error-banner iris-error-banner-dismissible"
          role="alert"
        >
          <span>{voiceError}</span>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Dismiss voice error"
            data-iris-tooltip="Dismiss"
            onClick={onClearVoiceError}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}

export function PendingQueueStrip({
  queuedSteers,
  pendingQueue,
  queuePaused,
  onResumeQueue,
  onEditSteer,
  onCancelSteer,
  onEditQueued,
  onSteerQueued,
  onRemoveQueued,
  onClearAll,
}: {
  readonly queuedSteers: readonly QueuedSteerItem[];
  readonly pendingQueue: readonly QueuedPrompt[];
  readonly queuePaused: boolean;
  readonly onResumeQueue: () => void;
  readonly onEditSteer: (steer: QueuedSteerItem) => void;
  readonly onCancelSteer: (steerId: string) => void;
  readonly onEditQueued: (item: QueuedPrompt) => void;
  readonly onSteerQueued: (item: QueuedPrompt) => void;
  readonly onRemoveQueued: (id: string) => void;
  readonly onClearAll?: (() => void) | undefined;
}) {
  if (queuedSteers.length === 0 && pendingQueue.length === 0) return null;
  const handleClearAll = () => {
    if (onClearAll !== undefined) {
      onClearAll();
      return;
    }
    for (const item of pendingQueue) onRemoveQueued(item.id);
  };
  return (
    <div className="iris-queue-strip" aria-label="Queued prompts">
      {queuedSteers.map((steer) => (
        <div key={steer.id} className="iris-queue-item iris-steer-item">
          <div className="iris-queue-item-copy">
            <span className="iris-steer-dot" aria-hidden="true" />
            <span className="iris-steer-tag">Steering next step</span>
            <span className="iris-nav-title" data-iris-tooltip={steer.text}>
              {steer.text}
            </span>
          </div>
          <div className="iris-ui-row" style={{ gap: "0.25rem" }}>
            <button
              type="button"
              className="iris-btn iris-btn-sm"
              onClick={() => {
                onEditSteer(steer);
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="iris-icon-btn"
              aria-label="Cancel steer"
              data-iris-tooltip="Cancel steer"
              onClick={() => {
                onCancelSteer(steer.id);
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      ))}
      {queuePaused ? (
        <div className="iris-queue-item">
          <span>Queue paused after stop or error.</span>
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={onResumeQueue}
          >
            <Play size={13} aria-hidden="true" /> Resume queue
          </button>
        </div>
      ) : null}
      {pendingQueue.length > 1 ? (
        <div className="iris-queue-item iris-queue-header">
          <span className="iris-queue-count">
            {String(pendingQueue.length)} queued messages
          </span>
          <button
            type="button"
            className="iris-btn iris-btn-sm iris-queue-clear-btn"
            onClick={handleClearAll}
          >
            Clear all
          </button>
        </div>
      ) : null}
      {pendingQueue.map((item) => {
        const fileCount = item.attachments?.length ?? 0;
        const label =
          item.text === ""
            ? `${String(fileCount)} attached ${fileCount === 1 ? "file" : "files"}`
            : item.text;
        return (
          <div key={item.id} className="iris-queue-item">
            <div className="iris-queue-item-copy">
              <span className="iris-queue-tag">After turn</span>
              <span
                className="iris-nav-title"
                data-iris-tooltip={item.text === "" ? label : item.text}
              >
                {label}
              </span>
              {fileCount > 0 && item.text !== "" ? (
                <span className="iris-queue-file-count">
                  +{String(fileCount)} {fileCount === 1 ? "file" : "files"}
                </span>
              ) : null}
            </div>
            <div className="iris-ui-row" style={{ gap: "0.25rem" }}>
              <button
                type="button"
                className="iris-btn iris-btn-sm"
                onClick={() => {
                  onEditQueued(item);
                }}
              >
                Edit
              </button>
              {queuePaused ? null : (
                <button
                  type="button"
                  className="iris-btn iris-btn-sm"
                  onClick={() => {
                    onSteerQueued(item);
                  }}
                >
                  Steer now
                </button>
              )}
              <button
                type="button"
                className="iris-icon-btn"
                aria-label="Remove queued prompt"
                onClick={() => {
                  onRemoveQueued(item.id);
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
