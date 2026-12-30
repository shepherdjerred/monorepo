import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import {
  Archive,
  ArchiveRestore,
  MoreHorizontal,
  Pin,
  PinOff,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";

const REVEAL_THRESHOLD_PX = 24;

export function SwipeRevealTopicRow({
  topic,
  actions,
  onOpenActions,
  children,
}: {
  readonly topic: SessionMeta;
  readonly actions: ChatActionHandlers;
  readonly onOpenActions: (topic: SessionMeta) => void;
  readonly children: ReactNode;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const onScroll = () => {
      setRevealed(scroller.scrollLeft > REVEAL_THRESHOLD_PX);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);

  const resetSwipe = () => {
    scrollerRef.current?.scrollTo({ left: 0, behavior: "auto" });
    setRevealed(false);
  };

  const archived = topic.archivedAt !== null;
  const actionTabIndex = revealed ? 0 : -1;

  return (
    <li className="iris-nav-item">
      <div ref={scrollerRef} className="iris-swipe-reveal">
        <div
          ref={contentRef}
          className="iris-swipe-reveal-content"
          onFocus={(event) => {
            if (
              event.target instanceof Element &&
              event.target.matches(":focus-visible")
            ) {
              contentRef.current?.scrollIntoView({
                block: "nearest",
                inline: "start",
              });
            }
          }}
        >
          {children}
          <button
            type="button"
            className="iris-icon-btn iris-swipe-reveal-trigger"
            aria-label={`More actions for ${topic.title}`}
            aria-haspopup="dialog"
            onClick={() => {
              resetSwipe();
              onOpenActions(topic);
            }}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </button>
        </div>

        <div
          className="iris-swipe-reveal-panel"
          role="group"
          aria-label={`${topic.title} quick actions`}
        >
          <button
            type="button"
            className="iris-swipe-action-btn iris-swipe-action-pin"
            aria-label={`${topic.pinned ? "Unpin" : "Pin"} ${topic.title}`}
            tabIndex={actionTabIndex}
            onClick={() => {
              resetSwipe();
              actions.onTogglePinChat(topic);
            }}
          >
            {topic.pinned ? (
              <PinOff size={14} aria-hidden="true" />
            ) : (
              <Pin size={14} aria-hidden="true" />
            )}
            <span>{topic.pinned ? "Unpin" : "Pin"}</span>
          </button>

          <button
            type="button"
            className="iris-swipe-action-btn iris-swipe-action-archive"
            aria-label={`${archived ? "Restore" : "Archive"} ${topic.title}`}
            tabIndex={actionTabIndex}
            onClick={() => {
              resetSwipe();
              actions.onToggleArchiveChat(topic);
            }}
          >
            {archived ? (
              <ArchiveRestore size={14} aria-hidden="true" />
            ) : (
              <Archive size={14} aria-hidden="true" />
            )}
            <span>{archived ? "Restore" : "Archive"}</span>
          </button>

          <button
            type="button"
            className="iris-swipe-action-btn iris-swipe-action-more"
            aria-label={`All actions for ${topic.title}`}
            aria-haspopup="dialog"
            tabIndex={actionTabIndex}
            onClick={() => {
              resetSwipe();
              onOpenActions(topic);
            }}
          >
            <MoreHorizontal size={14} aria-hidden="true" />
            <span>More</span>
          </button>
        </div>
      </div>
    </li>
  );
}
