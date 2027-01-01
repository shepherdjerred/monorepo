import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown } from "lucide-react";
import { useEffect, type ReactNode, type RefObject } from "react";
import {
  canRegenerateAssistantEntry,
  getConsecutiveAssistantDivider,
  getDateDividerForIndex,
} from "#src/features/chat/format/message-dividers.ts";
import {
  useStableHtmlRevisions,
  useStickyVirtualization,
} from "#src/features/chat/message-list-hooks.ts";
import {
  MessageRow,
  type MessageRowSharedProps,
} from "#src/features/chat/message-row.tsx";
import type { ChatStatusIndicator } from "#src/features/chat/format/chat-status.ts";
import { WelcomeHero } from "#src/features/chat/welcome/welcome-hero.tsx";
import {
  prefersReducedMotion,
  useTranscriptScroll,
} from "#src/sync/transcript-scroll.ts";
import { useVisibleClockMs } from "#src/sync/visible-clock.ts";

const EMPTY_LIVE_TOOL_TAIL: Readonly<Record<string, string>> = {};
const DEFER_RENDER_MIN_MESSAGES = 12;
const DEFER_RENDER_KEEP_RECENT = 6;
const SKELETON_LINES = ["94%", "82%", "58%"] as const;

type ListProps = {
  readonly entries: readonly ActiveBranchEntry[];
  readonly isVirtualized: boolean;
  readonly firstUnreadIdx: number;
  readonly highlightIndex: number;
  readonly activeHighlightId: string | null;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly scrollToEndRef: RefObject<(() => void) | null>;
  readonly renderEntryBody: (entry: ActiveBranchEntry, i: number) => ReactNode;
};

export function ChatLoadingSkeleton() {
  return (
    <main className="iris-chat-layout" data-empty="false">
      <div className="iris-transcript-scroll">
        <div
          className="iris-transcript-inner iris-chat-skeleton iris-message-list"
          role="status"
          aria-label="Loading conversation"
          aria-busy="true"
        >
          <div className="iris-message iris-message-user" aria-hidden="true">
            <span className="iris-chat-skeleton-bar iris-chat-skeleton-bubble" />
          </div>
          <div
            className="iris-message iris-message-assistant"
            aria-hidden="true"
          >
            {SKELETON_LINES.map((inlineSize) => (
              <span
                key={inlineSize}
                className="iris-chat-skeleton-bar"
                style={{ inlineSize }}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="iris-composer-dock" aria-hidden="true">
        <div className="iris-composer-shell">
          <div className="iris-composer-box iris-chat-skeleton">
            <span
              className="iris-chat-skeleton-bar"
              style={{ inlineSize: "34%" }}
            />
          </div>
        </div>
      </div>
    </main>
  );
}

function VirtualizedList(props: ListProps) {
  "use no memo";
  const virtualizer = useVirtualizer({
    count: props.entries.length,
    getScrollElement: () => props.scrollRef.current,
    estimateSize: () => 180,
    overscan: 6,
  });
  useEffect(() => {
    virtualizer.measure();
  }, [props.firstUnreadIdx, virtualizer]);
  useEffect(() => {
    const endRef = props.scrollToEndRef;
    endRef.current = () => {
      if (props.entries.length > 0)
        virtualizer.scrollToIndex(props.entries.length - 1, {
          align: "end",
          behavior: "auto",
        });
    };
    return () => {
      endRef.current = null;
    };
  }, [props.entries.length, props.scrollToEndRef, virtualizer]);
  useEffect(() => {
    if (props.highlightIndex < 0) return;
    virtualizer.scrollToIndex(props.highlightIndex, {
      align: "center",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, [props.highlightIndex, virtualizer]);
  return (
    <ol
      role="list"
      aria-live="off"
      className="iris-message-list"
      style={{
        height: `${String(virtualizer.getTotalSize())}px`,
        position: "relative",
      }}
    >
      {virtualizer.getVirtualItems().map((vItem) => {
        const entry = props.entries[vItem.index];
        if (entry === undefined) return null;
        return (
          <li
            key={entry.message.localKey}
            data-index={vItem.index}
            data-msg-id={entry.message.id}
            data-jump-highlight={
              entry.message.id === props.activeHighlightId ? "true" : undefined
            }
            ref={virtualizer.measureElement}
            style={{
              position: "absolute",
              top: `${String(vItem.start)}px`,
              left: 0,
              width: "100%",
            }}
          >
            {props.renderEntryBody(entry, vItem.index)}
          </li>
        );
      })}
    </ol>
  );
}

function StatusFooter({
  indicator,
}: {
  readonly indicator: ChatStatusIndicator | null;
}) {
  if (indicator === null) return null;
  return indicator.kind === "banner" ? (
    <div className="iris-status-banner" style={{ marginTop: "0.75rem" }}>
      <span>{indicator.label}</span>
    </div>
  ) : (
    <div className="iris-thinking-row" role="status">
      <span className="iris-thinking-dot" aria-hidden="true" />
      <span className="iris-thinking-text">{indicator.label}</span>
    </div>
  );
}

function TranscriptEntries(
  props: ListProps & {
    readonly sessionKind: "home" | "topic";
    readonly clockMs: number;
  },
) {
  if (props.entries.length === 0) {
    return <WelcomeHero kind={props.sessionKind} clockMs={props.clockMs} />;
  }
  if (props.isVirtualized) return <VirtualizedList {...props} />;
  const deferBeforeIdx =
    props.entries.length > DEFER_RENDER_MIN_MESSAGES
      ? props.entries.length - DEFER_RENDER_KEEP_RECENT
      : 0;
  return (
    <ol role="list" aria-live="off" className="iris-message-list">
      {props.entries.map((entry, idx) => {
        const defer =
          idx < deferBeforeIdx &&
          idx !== props.highlightIndex &&
          entry.message.id !== props.activeHighlightId;
        return (
          <li
            key={entry.message.localKey}
            className={defer ? "iris-msg-deferred" : undefined}
            data-msg-id={entry.message.id}
            data-jump-highlight={
              entry.message.id === props.activeHighlightId ? "true" : undefined
            }
          >
            {props.renderEntryBody(entry, idx)}
          </li>
        );
      })}
    </ol>
  );
}

export function MessageList(
  props: MessageRowSharedProps & {
    readonly entries: readonly ActiveBranchEntry[];
    readonly highlightIndex: number;
    readonly activeHighlightId: string | null;
    readonly lastReadSeq: number;
    readonly unreadCount: number;
    readonly isStreaming: boolean;
    readonly statusIndicator: ChatStatusIndicator | null;
    readonly onMarkRead: () => void;
  },
) {
  const { entries, highlightIndex, activeHighlightId, ...rest } = props;
  const { lastReadSeq, unreadCount, isStreaming, statusIndicator } = rest;
  const { onMarkRead, liveToolTail, ...rowProps } = rest;
  const htmlRevisions = useStableHtmlRevisions(rowProps.sessionId, entries);
  const isVirtualized = useStickyVirtualization(
    rowProps.sessionId,
    entries,
    isStreaming,
  );
  const clockMs = useVisibleClockMs();
  const scroll = useTranscriptScroll({
    entries,
    sessionKind: rowProps.sessionKind,
    highlightIndex,
    isStreaming,
    hasStatusIndicator: statusIndicator !== null,
    isVirtualized,
  });
  const firstUnreadIdx =
    unreadCount > 0
      ? entries.findIndex((i) => (i.message.seq ?? 0) > lastReadSeq)
      : -1;
  let lastAssistantIdx = -1;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]?.message.role === "assistant") {
      lastAssistantIdx = i;
      break;
    }
  }
  const renderEntryBody = (entry: ActiveBranchEntry, index: number) => {
    const dateLabel = getDateDividerForIndex(entries, index, clockMs);
    const showUnread = index === firstUnreadIdx;
    const turnDivider =
      dateLabel === null && !showUnread
        ? getConsecutiveAssistantDivider(entries, index)
        : null;
    const followsAssistant = entries[index - 1]?.message.role === "assistant";
    return (
      <>
        {dateLabel !== null && (
          <div className="iris-date-divider" role="separator">
            <span>{dateLabel}</span>
          </div>
        )}
        {showUnread && (
          <div className="iris-unread-divider" role="separator">
            <span>New since last read</span>
            <button
              type="button"
              className="iris-unread-clear"
              onClick={onMarkRead}
            >
              Mark read
            </button>
          </div>
        )}
        {turnDivider !== null && (
          <div className="iris-turn-divider" role="separator">
            <span data-iris-tooltip={turnDivider.fullTime ?? undefined}>
              {turnDivider.time === null
                ? turnDivider.label
                : `${turnDivider.label} · ${turnDivider.time}`}
            </span>
          </div>
        )}
        <MessageRow
          entry={entry}
          {...rowProps}
          isLast={index === lastAssistantIdx}
          canRegenerate={canRegenerateAssistantEntry(entries, index)}
          followsAssistant={followsAssistant}
          liveToolTail={
            entry.message.status === "streaming"
              ? liveToolTail
              : EMPTY_LIVE_TOOL_TAIL
          }
          htmlRevisions={htmlRevisions}
        />
      </>
    );
  };
  return (
    <>
      <div
        ref={scroll.scrollRef}
        className="iris-transcript-scroll"
        {...scroll.scrollHandlers}
      >
        <div ref={scroll.innerRef} className="iris-transcript-inner">
          <TranscriptEntries
            entries={entries}
            isVirtualized={isVirtualized}
            sessionKind={rowProps.sessionKind}
            clockMs={clockMs}
            firstUnreadIdx={firstUnreadIdx}
            highlightIndex={highlightIndex}
            activeHighlightId={activeHighlightId}
            scrollRef={scroll.scrollRef}
            scrollToEndRef={scroll.scrollToEndRef}
            renderEntryBody={renderEntryBody}
          />
          <StatusFooter indicator={statusIndicator} />
          {rowProps.sessionKind === "topic" && entries.length > 0 && (
            <div style={{ minBlockSize: "6rem" }} aria-hidden="true" />
          )}
        </div>
      </div>
      <button
        type="button"
        className="iris-scroll-fab"
        data-visible={scroll.detached ? "true" : "false"}
        aria-hidden={!scroll.detached}
        tabIndex={scroll.detached ? 0 : -1}
        aria-label={isStreaming ? "Jump to new output" : "Scroll to bottom"}
        data-iris-tooltip={isStreaming ? "New output" : "Scroll to bottom"}
        onClick={scroll.scrollToBottom}
      >
        <ArrowDown size={15} aria-hidden="true" />
        {isStreaming && <span>New output</span>}
      </button>
    </>
  );
}
