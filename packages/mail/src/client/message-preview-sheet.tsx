import {
  Banner,
  Button,
  ExactTime,
  Sheet,
  State,
  StatusGlyph,
  isEditableTarget,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessageDetail,
  type AdminMessageSummary,
} from "@shepherdjerred/mail/shared/contract.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useCallback, useState, type RefCallback } from "react";

import { useAdminMessageDetail, useRetryMessageMutation } from "./api.ts";
import {
  formatRecipientsCompact,
  messageStatusLabel,
  messageStatusSeverity,
} from "./format.ts";
import { MailCliStrip, PreviewBody } from "./mail-cli-strip.tsx";
import { stepPreviewMessageId } from "./mail-cli.ts";
import { MailLink } from "./router-link.tsx";

function formatPreviewDescription(
  summary: AdminMessageSummary | undefined,
  currentIndex: number,
  total: number,
): string | undefined {
  if (summary === undefined) {
    return undefined;
  }
  const parts = [
    formatMailClientLabel(summary.clientId),
    formatRecipientsCompact(summary.recipients),
  ];
  if (currentIndex >= 0) {
    parts.push(`${String(currentIndex + 1)} of ${String(total)}`);
  }
  return parts.join(" · ");
}

function handleStepKeyEvent(
  event: KeyboardEvent,
  items: readonly AdminMessageSummary[],
  previewId: string,
  onStep: (targetId: string) => void,
): void {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event.target)
  ) {
    return;
  }
  const direction =
    event.key === "[" ? "prev" : event.key === "]" ? "next" : null;
  if (direction === null) {
    return;
  }
  const target = stepPreviewMessageId(items, previewId, direction);
  if (target !== null && target !== previewId) {
    event.preventDefault();
    onStep(target);
  }
}

function PreviewSheetActions({
  previewId,
  prevId,
  nextId,
  canRetry,
  isRetrying,
  onStep,
  onRetry,
  onClose,
}: {
  readonly previewId: string;
  readonly prevId: string | null;
  readonly nextId: string | null;
  readonly canRetry: boolean;
  readonly isRetrying: boolean;
  readonly onStep: (id: string) => void;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const canStepPrev = prevId !== null && prevId !== previewId;
  const canStepNext = nextId !== null && nextId !== previewId;

  return (
    <div className="mail-preview-actions">
      <div className="mail-preview-step">
        <Button
          disabled={!canStepPrev}
          title="Previous message ([)"
          aria-keyshortcuts="["
          onClick={() => {
            if (prevId !== null) {
              onStep(prevId);
            }
          }}
        >
          Prev ([)
        </Button>
        <Button
          disabled={!canStepNext}
          title="Next message (])"
          aria-keyshortcuts="]"
          onClick={() => {
            if (nextId !== null) {
              onStep(nextId);
            }
          }}
        >
          Next (])
        </Button>
      </div>
      <div className="mail-preview-step">
        {canRetry ? (
          <Button variant="primary" disabled={isRetrying} onClick={onRetry}>
            {isRetrying ? "Queueing…" : "Retry delivery"}
          </Button>
        ) : null}
        <MailLink
          className="ui-btn"
          href={`/messages/${encodeURIComponent(previewId)}`}
          onClick={onClose}
        >
          Open full details
        </MailLink>
      </div>
    </div>
  );
}

function PreviewSheetContent({
  previewId,
  summary,
  subjectText,
  canRetry,
  retryNotice,
  retryError,
  detail,
  onRefetch,
  stepKeysRef,
}: {
  readonly previewId: string;
  readonly summary: AdminMessageSummary | undefined;
  readonly subjectText: string;
  readonly canRetry: boolean;
  readonly retryNotice: string | null;
  readonly retryError: string | null;
  readonly detail: Loaded<AdminMessageDetail>;
  readonly onRefetch: () => void;
  readonly stepKeysRef: RefCallback<HTMLDivElement>;
}): React.JSX.Element {
  return (
    <div ref={stepKeysRef} className="mail-preview-stack">
      {summary === undefined ? null : (
        <div className="mail-preview-meta">
          <StatusGlyph
            severity={messageStatusSeverity(summary.status)}
            label={messageStatusLabel(summary.status)}
          />
          <span className="ui-muted">
            Updated <ExactTime value={summary.updatedAt} />
          </span>
          <span className="ui-mono ui-muted">{summary.id}</span>
        </div>
      )}

      <MailCliStrip id={previewId} canRetry={canRetry} />

      {retryNotice === null ? null : (
        <Banner severity="ok" role="status">
          {retryNotice}
        </Banner>
      )}
      {retryError === null ? null : (
        <Banner severity="error" role="alert">
          {retryError}
        </Banner>
      )}

      <LoadingBlock
        values={{ detail }}
        fallback={<State kind="loading">Loading message preview…</State>}
        renderError={([failure]) => (
          <Banner
            severity="error"
            role="alert"
            actions={<Button onClick={onRefetch}>Retry</Button>}
          >
            {Loaded.messageOf(failure.error)}
          </Banner>
        )}
      >
        {({ detail: data }, { errors }) => (
          <>
            {errors.length > 0 ? (
              <Banner severity="warning" role="status">
                Showing the last known message preview. Refresh failed.
              </Banner>
            ) : null}
            {data.lastError !== null && data.lastError.length > 0 ? (
              <Banner severity="error">{data.lastError}</Banner>
            ) : null}
            <PreviewBody
              key={data.id}
              detail={data}
              subjectText={subjectText}
            />
          </>
        )}
      </LoadingBlock>
    </div>
  );
}

/**
 * Right-side `Sheet` quick-peek drawer for inspecting an outbound message's
 * rendered `EmailPreview`, CLI retry command, and `[`/`]` stepping between rows.
 */
export function MessagePreviewSheet({
  items,
  previewId,
  onPreviewIdChange,
}: {
  readonly items: readonly AdminMessageSummary[];
  readonly previewId: string | null;
  readonly onPreviewIdChange: (id: string | null) => void;
}): React.JSX.Element {
  const currentIndex =
    previewId === null ? -1 : items.findIndex((item) => item.id === previewId);
  const summary = items[currentIndex];
  const prevId = stepPreviewMessageId(items, previewId, "prev");
  const nextId = stepPreviewMessageId(items, previewId, "next");

  const detailQuery = useAdminMessageDetail(previewId ?? "");
  const retryMutation = useRetryMessageMutation(previewId ?? "");
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const detail = Loaded.fromQuery(detailQuery);

  const stepTo = useCallback(
    (targetId: string): void => {
      setRetryNotice(null);
      onPreviewIdChange(targetId);
    },
    [onPreviewIdChange],
  );

  // React 19 ref callback binds `[` / `]` stepping while the drawer is open
  // without a `useEffect`.
  const bindStepKeys = useCallback(
    (node: HTMLDivElement | null) => {
      if (
        node === null ||
        previewId === null ||
        typeof document === "undefined"
      ) {
        return;
      }
      const onKeyDown = (event: KeyboardEvent): void => {
        handleStepKeyEvent(event, items, previewId, stepTo);
      };
      document.addEventListener("keydown", onKeyDown);
      return () => {
        document.removeEventListener("keydown", onKeyDown);
      };
    },
    [items, previewId, stepTo],
  );

  const subjectText =
    summary !== undefined && summary.subject.length > 0
      ? summary.subject
      : "(no subject)";
  const description = formatPreviewDescription(
    summary,
    currentIndex,
    items.length,
  );
  const canRetry =
    summary?.status === "failed" || summary?.status === "retrying";
  const retryError = retryMutation.isError
    ? retryMutation.error instanceof Error
      ? retryMutation.error.message
      : "Unable to retry message delivery."
    : null;

  const handleRetry = (): void => {
    if (previewId === null) return;
    setRetryNotice(null);
    retryMutation.mutate(
      { id: previewId },
      {
        onSuccess: (response) => {
          setRetryNotice(
            `Queued message ${response.message.id} for immediate delivery retry.`,
          );
        },
      },
    );
  };

  return (
    <Sheet
      title={subjectText}
      {...(description === undefined ? {} : { description })}
      side="right"
      size="lg"
      open={previewId !== null}
      onOpenChange={(open) => {
        if (!open) {
          setRetryNotice(null);
          onPreviewIdChange(null);
        }
      }}
      actions={
        previewId === null ? undefined : (
          <PreviewSheetActions
            previewId={previewId}
            prevId={prevId}
            nextId={nextId}
            canRetry={canRetry}
            isRetrying={retryMutation.isPending}
            onStep={stepTo}
            onRetry={handleRetry}
            onClose={() => {
              onPreviewIdChange(null);
            }}
          />
        )
      }
    >
      {previewId === null ? null : (
        <PreviewSheetContent
          previewId={previewId}
          summary={summary}
          subjectText={subjectText}
          canRetry={canRetry}
          retryNotice={retryNotice}
          retryError={retryError}
          detail={detail}
          onRefetch={() => {
            void detailQuery.refetch();
          }}
          stepKeysRef={bindStepKeys}
        />
      )}
    </Sheet>
  );
}
