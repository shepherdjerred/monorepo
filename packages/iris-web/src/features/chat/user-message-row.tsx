import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { Check, ChevronLeft, ChevronRight, Copy, Pencil } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { AttachmentView } from "#src/features/chat/attachments/attachment-view.tsx";
import type { UploadedAttachment } from "#src/sync/uploads.ts";

const APPLE_PLATFORM_RE = /mac|iphone|ipad|ipod/iu;
function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaData: unknown = Reflect.get(navigator, "userAgentData");
  const platform: unknown =
    typeof uaData === "object" && uaData !== null
      ? Reflect.get(uaData, "platform")
      : null;
  return APPLE_PLATFORM_RE.test(
    typeof platform === "string" && platform !== ""
      ? platform
      : navigator.userAgent,
  );
}
function extractUserPlainText(entry: ActiveBranchEntry): string {
  return entry.message.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n\n");
}
function extractExistingAttachments(
  entry: ActiveBranchEntry,
): readonly UploadedAttachment[] {
  return entry.message.parts
    .filter((p) => p.type === "file")
    .map(({ blobRef, name, mediaType, sizeBytes }) => ({
      blobRef,
      name,
      mediaType,
      sizeBytes,
    }));
}
function UserBranchNav({
  entry,
  parentKey,
  onSelectBranch,
}: {
  readonly entry: ActiveBranchEntry;
  readonly parentKey: string;
  readonly onSelectBranch: (parentKey: string, messageId: string) => void;
}) {
  if (entry.siblingCount <= 1) return null;
  const pick = (delta: number) => {
    const id = entry.siblingIds[entry.siblingIndex + delta];
    if (id !== undefined) onSelectBranch(parentKey, id);
  };
  return (
    <div className="iris-user-branch-nav">
      <button
        type="button"
        className="iris-icon-btn"
        aria-label="Previous edit version"
        disabled={entry.siblingIndex <= 0}
        onClick={() => {
          pick(-1);
        }}
      >
        <ChevronLeft size={13} aria-hidden="true" />
      </button>
      <span className="iris-message-meta">
        {entry.siblingIndex + 1}/{entry.siblingCount}
      </span>
      <button
        type="button"
        className="iris-icon-btn"
        aria-label="Next edit version"
        disabled={entry.siblingIndex >= entry.siblingCount - 1}
        onClick={() => {
          pick(1);
        }}
      >
        <ChevronRight size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

function UserMessageEditor({
  initialText,
  attachmentCount,
  onCancel,
  onSave,
}: {
  readonly initialText: string;
  readonly attachmentCount: number;
  readonly onCancel: () => void;
  readonly onSave: (nextText: string) => void;
}) {
  const editFieldId = useId();
  const [draft, setDraft] = useState(initialText);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastCompEndRef = useRef<number | null>(null);

  useEffect(() => {
    const area = textareaRef.current;
    if (area === null) return;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }, []);

  const trimmedDraft = draft.trim();
  const canSave =
    trimmedDraft !== initialText.trim() &&
    (trimmedDraft !== "" || attachmentCount > 0);
  const submit = () => {
    if (canSave) onSave(trimmedDraft);
  };
  const submitShortcut = isApplePlatform() ? "⌘↵" : "Ctrl+↵";

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      const imeDone =
        lastCompEndRef.current !== null &&
        Math.abs(event.timeStamp - lastCompEndRef.current) < 50;
      if (!imeDone && !event.nativeEvent.isComposing) submit();
    }
  };

  return (
    <article className="iris-message iris-message-user">
      <div className="iris-user-edit-box">
        <label htmlFor={editFieldId} className="visually-hidden">
          Edit message
        </label>
        <textarea
          id={editFieldId}
          ref={textareaRef}
          className="iris-user-edit-textarea"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onCompositionEnd={(event) => {
            lastCompEndRef.current = event.timeStamp;
          }}
          onKeyDown={handleKeyDown}
        />
        {attachmentCount > 0 ? (
          <div className="iris-message-meta">
            <span>
              Keeping {String(attachmentCount)}{" "}
              {attachmentCount === 1 ? "attachment" : "attachments"}
            </span>
          </div>
        ) : null}
        <div className="iris-user-edit-actions">
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            onClick={onCancel}
          >
            Cancel <kbd className="iris-kbd">Esc</kbd>
          </button>
          <button
            type="button"
            className="iris-btn iris-btn-primary iris-btn-sm"
            disabled={!canSave}
            onClick={submit}
          >
            Save &amp; Branch{" "}
            <kbd className="iris-kbd iris-kbd-accent">{submitShortcut}</kbd>
          </button>
        </div>
      </div>
    </article>
  );
}

export function UserMessageRow({
  entry,
  sessionId,
  onSelectBranch,
  onEditMessage,
}: {
  readonly entry: ActiveBranchEntry;
  readonly sessionId: string;
  readonly onSelectBranch: (parentKey: string, messageId: string) => void;
  readonly onEditMessage: (
    parentMessageId: string | null,
    text: string,
    attachments: readonly UploadedAttachment[],
  ) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const editBtnRef = useRef<HTMLButtonElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (!editing && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      (editBtnRef.current ?? articleRef.current)?.focus({
        preventScroll: true,
      });
    }
  }, [editing]);

  const { message } = entry;
  const parentKey = message.parentMessageId ?? "__root__";
  const originalText = extractUserPlainText(entry);
  const existingAttachments = extractExistingAttachments(entry);
  const fileParts = message.parts.filter((part) => part.type === "file");
  const textParts = message.parts
    .filter((part) => part.type === "text")
    .filter((part) => part.text.trim() !== "");

  const handleBubbleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("a, button, summary, details, input") !== null
    )
      return;
    if ((globalThis.getSelection()?.toString().trim() ?? "") !== "") return;
    setActionsOpen((prev) => !prev);
  };

  const handleCopy = async () => {
    if (originalText === "") return;
    await navigator.clipboard.writeText(originalText);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1500);
  };
  const closeEditor = () => {
    restoreFocusRef.current = true;
    setEditing(false);
  };
  if (editing) {
    return (
      <UserMessageEditor
        initialText={originalText}
        attachmentCount={existingAttachments.length}
        onCancel={closeEditor}
        onSave={(nextText) => {
          closeEditor();
          onEditMessage(message.parentMessageId, nextText, existingAttachments);
        }}
      />
    );
  }
  const timeLabel = new Date(message.createdAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <article
      ref={articleRef}
      tabIndex={-1}
      className="iris-message iris-message-user"
      data-actions-open={actionsOpen ? "true" : "false"}
    >
      {fileParts.length > 0 ? (
        <div className="iris-user-attachments-row" onClick={handleBubbleClick}>
          {fileParts.map((part) => (
            <AttachmentView
              key={part.partId}
              sessionId={sessionId}
              part={part}
              variant="user-tile"
            />
          ))}
        </div>
      ) : null}
      {textParts.length > 0 ? (
        <div className="iris-message-user-bubble" onClick={handleBubbleClick}>
          {textParts.map((part) => (
            <SafeMarkdown
              key={part.partId}
              content={part.text}
              keyPrefix={`${message.id}-${part.partId}`}
              preserveLineBreaks
            />
          ))}
        </div>
      ) : null}
      <div
        className="iris-message-user-footer"
        data-always-visible={entry.siblingCount > 1 ? "true" : "false"}
      >
        <UserBranchNav
          entry={entry}
          parentKey={parentKey}
          onSelectBranch={onSelectBranch}
        />
        {message.source === "web" ? null : (
          <span className="iris-pill">{message.source}</span>
        )}
        <time dateTime={message.createdAt}>{timeLabel}</time>
        <button
          ref={editBtnRef}
          type="button"
          className="iris-icon-btn"
          aria-label="Edit message and branch"
          data-iris-tooltip="Edit & branch"
          onClick={() => {
            setEditing(true);
          }}
        >
          <Pencil size={13} aria-hidden="true" />
        </button>
        {originalText === "" ? null : (
          <button
            type="button"
            className="iris-icon-btn"
            aria-label={copied ? "Copied message" : "Copy message"}
            data-iris-tooltip={copied ? "Copied" : "Copy"}
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
          </button>
        )}
      </div>
    </article>
  );
}
