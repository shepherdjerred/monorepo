import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import type { UiHostAction } from "@shepherdjerred/iris-protocol/ui-nodes";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { IrisUiHost } from "@shepherdjerred/iris-ui/react";
import {
  Activity,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Share2,
} from "lucide-react";
import { memo, useState } from "react";
import { ActivityTimeline } from "#src/features/chat/activity-timeline.tsx";
import { AttachmentView } from "#src/features/chat/attachments/attachment-view.tsx";
import { FirstPartyPreviewStrip } from "#src/features/chat/first-party-cards.tsx";
import { partitionMessageParts } from "#src/features/chat/format/activity-format.ts";
import {
  extractPlainText,
  formatMessageTime,
} from "#src/features/chat/format/message-dividers.ts";
import { MessageOutcomeBanner } from "#src/features/chat/format/message-outcome.tsx";
import {
  AssistantStatusBadges,
  MessageMoreMenu,
} from "#src/features/chat/message-meta.tsx";
import { RetryModelMenu } from "#src/features/chat/retry-model-menu.tsx";
import { SourcesStrip } from "#src/features/chat/sources-strip.tsx";
import { UserMessageRow } from "#src/features/chat/user-message-row.tsx";
import {
  canNativeShare,
  nativeShare,
} from "#src/features/mobile/mobile-hooks.ts";
import {
  useWorkbench,
  type HtmlArtifactRevision,
} from "#src/features/workbench/workbench-context.tsx";
import { pushToast } from "#src/sync/toast-store.ts";
import type { UploadedAttachment } from "#src/sync/uploads.ts";

const SANDBOX_WORKER_URL = "/api/sandbox-worker.js";

function useCopyMessageText(entry: ActiveBranchEntry) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const text = extractPlainText(entry);
    if (text === "") return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      pushToast({ message: "Copied to clipboard" });
      setTimeout(() => {
        setCopied(false);
      }, 1500);
    } catch {
      pushToast({ message: "Could not copy to clipboard", tone: "danger" });
    }
  };
  return { copied, copy };
}

export type MessageRowSharedProps = {
  readonly sessionId: string;
  readonly sessionKind: "home" | "topic";
  readonly liveToolTail: Readonly<Record<string, string>>;
  readonly models: readonly ModelOption[];
  readonly htmlRevisions?: readonly HtmlArtifactRevision[] | undefined;
  readonly onSelectBranch: (parentKey: string, messageId: string) => void;
  readonly onEditMessage: (
    parentMessageId: string | null,
    text: string,
    attachments: readonly UploadedAttachment[],
  ) => void;
  readonly onRegenerate: (userMessageId: string, modelId?: string) => void;
  readonly onForkTopic: (messageId: string) => void;
  readonly onMarkUnread: (seq: number) => void;
  readonly onQuoteMessage?: ((text: string) => void) | undefined;
  readonly onHostAction: (
    messageId: string,
    widgetId: string,
    action: UiHostAction,
  ) => void;
};

type AssistantActionProps = Pick<
  MessageRowSharedProps,
  | "models"
  | "onSelectBranch"
  | "onRegenerate"
  | "onForkTopic"
  | "onMarkUnread"
  | "onQuoteMessage"
> & {
  readonly entry: ActiveBranchEntry;
  readonly canRegenerate: boolean;
};

function AssistantActions({
  entry,
  canRegenerate,
  models,
  onSelectBranch,
  onRegenerate,
  onForkTopic,
  onMarkUnread,
  onQuoteMessage,
}: AssistantActionProps) {
  const { copied, copy } = useCopyMessageText(entry);
  const { message } = entry;
  const parentKey = message.parentMessageId ?? "__root__";

  return (
    <footer className="iris-message-actions">
      {entry.siblingCount > 1 ? (
        <div className="iris-ui-row" style={{ gap: "0.1rem" }}>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Previous response version"
            disabled={entry.siblingIndex <= 0}
            onClick={() => {
              const prevId = entry.siblingIds[entry.siblingIndex - 1];
              if (prevId !== undefined) onSelectBranch(parentKey, prevId);
            }}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span className="iris-message-meta">
            {entry.siblingIndex + 1}/{entry.siblingCount}
          </span>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Next response version"
            disabled={entry.siblingIndex >= entry.siblingCount - 1}
            onClick={() => {
              const nextId = entry.siblingIds[entry.siblingIndex + 1];
              if (nextId !== undefined) onSelectBranch(parentKey, nextId);
            }}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <button
        type="button"
        className="iris-icon-btn"
        aria-label={copied ? "Copied message" : "Copy message"}
        data-iris-tooltip={copied ? "Copied" : "Copy"}
        onClick={() => void copy()}
      >
        {copied ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
      </button>

      {canNativeShare() ? (
        <button
          type="button"
          className="iris-icon-btn"
          aria-label="Share message"
          data-iris-tooltip="Share"
          onClick={() =>
            void nativeShare({ title: "Iris", text: extractPlainText(entry) })
          }
        >
          <Share2 size={14} aria-hidden="true" />
        </button>
      ) : null}

      {canRegenerate && message.parentMessageId !== null ? (
        <RetryModelMenu
          parentMessageId={message.parentMessageId}
          currentModelId={message.metadata?.modelId}
          models={models}
          onRegenerate={onRegenerate}
        />
      ) : null}

      <MessageMoreMenu
        entry={entry}
        models={models}
        onForkTopic={onForkTopic}
        onMarkUnread={onMarkUnread}
        onQuoteMessage={onQuoteMessage}
      />
    </footer>
  );
}

export const MessageRow = memo(function MessageRow({
  entry,
  isLast,
  canRegenerate,
  followsAssistant,
  sessionId,
  liveToolTail,
  models,
  htmlRevisions,
  onSelectBranch,
  onEditMessage,
  onRegenerate,
  onForkTopic,
  onMarkUnread,
  onQuoteMessage,
  onHostAction,
}: MessageRowSharedProps & {
  readonly entry: ActiveBranchEntry;
  readonly isLast?: boolean | undefined;
  readonly canRegenerate?: boolean | undefined;
  readonly followsAssistant?: boolean | undefined;
}) {
  const { openWorkbench } = useWorkbench();
  const { message } = entry;
  const isStreaming = message.status === "streaming";

  if (message.role === "system") {
    const label = extractPlainText(entry) || "Context cleared";
    return (
      <div className="iris-context-divider" role="separator">
        <span>{label}</span>
      </div>
    );
  }

  if (message.role === "user") {
    return (
      <UserMessageRow
        entry={entry}
        sessionId={sessionId}
        onSelectBranch={onSelectBranch}
        onEditMessage={onEditMessage}
      />
    );
  }

  const sourceParts = message.parts.flatMap((part) =>
    part.type === "source_url" ? [part] : [],
  );
  const segments = partitionMessageParts(message.parts);
  const activityGroupCount = segments.filter(
    (segment) => segment.kind === "activity",
  ).length;
  const hasContentSegments = segments.some(
    (segment) => segment.kind === "content",
  );
  const plainText = extractPlainText(entry);
  const isHeartbeat = message.source === "heartbeat";
  const heartbeatTime = isHeartbeat
    ? formatMessageTime(message.createdAt)
    : null;
  const allowRegenerate =
    canRegenerate ?? (message.parentMessageId !== null && !isHeartbeat);
  const handleWidgetAction = (widgetId: string, action: UiHostAction) => {
    onHostAction(message.id, widgetId, action);
  };

  const body = (
    <>
      <AssistantStatusBadges message={message} />
      {segments.map((segment, index) => {
        if (segment.kind === "activity") {
          const recoveredLater = segments
            .slice(index + 1)
            .some(
              (later) =>
                later.kind === "activity" &&
                later.parts.some(
                  (p) => p.type === "tool" && p.state === "output_available",
                ),
            );
          return (
            <ActivityTimeline
              key={segment.key}
              sessionId={sessionId}
              parts={segment.parts}
              liveToolTail={liveToolTail}
              isStreaming={isStreaming}
              isTrailing={index === segments.length - 1}
              recoveredLater={recoveredLater}
              messageCreatedAt={message.createdAt}
              fallbackDurationMs={
                activityGroupCount === 1
                  ? message.metadata?.durationMs
                  : undefined
              }
            />
          );
        }
        const { part } = segment;
        if (part.type === "text") {
          return (
            <SafeMarkdown
              key={segment.key}
              keyPrefix={`${message.id}-${part.partId}`}
              content={part.text}
              streaming={isStreaming}
              sources={sourceParts}
            />
          );
        }
        if (part.type === "file") {
          return (
            <AttachmentView
              key={segment.key}
              sessionId={sessionId}
              part={part}
              htmlRevisions={htmlRevisions}
            />
          );
        }
        return (
          <IrisUiHost
            key={segment.key}
            instanceId={`${message.id}:${part.partId}`}
            part={part}
            workerUrl={SANDBOX_WORKER_URL}
            onOpenWorkbench={() => {
              openWorkbench({
                kind: "ui_widget",
                sessionId,
                messageId: message.id,
                part,
                title: "Interactive view",
                onHostAction: handleWidgetAction,
              });
            }}
            onHostAction={handleWidgetAction}
          />
        );
      })}
      <MessageOutcomeBanner
        message={message}
        hasActivitySegments={activityGroupCount > 0}
        hasContentSegments={hasContentSegments}
        onRegenerate={onRegenerate}
      />
      <FirstPartyPreviewStrip markdown={plainText} isStreaming={isStreaming} />
      <SourcesStrip sources={sourceParts} />
    </>
  );

  return (
    <article
      className={
        isHeartbeat
          ? "iris-message iris-message-assistant iris-message-heartbeat"
          : "iris-message iris-message-assistant"
      }
      data-source={message.source}
      data-follows-assistant={followsAssistant === true ? "true" : undefined}
      data-latest={isLast === undefined ? undefined : String(isLast)}
    >
      {isHeartbeat ? (
        <div className="iris-heartbeat-card">
          <header className="iris-heartbeat-card-header">
            <span className="iris-heartbeat-card-label">
              <Activity size={13} aria-hidden="true" />
              <span>Heartbeat check</span>
            </span>
            {heartbeatTime === null || heartbeatTime.short === null ? null : (
              <time
                dateTime={message.createdAt}
                className="iris-heartbeat-card-time"
                data-iris-tooltip={heartbeatTime.full}
              >
                {heartbeatTime.short}
              </time>
            )}
          </header>
          {body}
        </div>
      ) : (
        body
      )}
      {isStreaming ? null : (
        <AssistantActions
          entry={entry}
          canRegenerate={allowRegenerate}
          models={models}
          onSelectBranch={onSelectBranch}
          onRegenerate={onRegenerate}
          onForkTopic={onForkTopic}
          onMarkUnread={onMarkUnread}
          onQuoteMessage={onQuoteMessage}
        />
      )}
    </article>
  );
});
