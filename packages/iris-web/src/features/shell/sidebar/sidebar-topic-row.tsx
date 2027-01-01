import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import { Link } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { SwipeRevealTopicRow } from "#src/features/mobile/swipe-reveal-row.tsx";
import {
  ChatContextMenuRegion,
  type ChatActionHandlers,
} from "#src/features/shell/chat-actions-menu.tsx";
import { SessionActivityBadges } from "#src/features/shell/sidebar-primary.tsx";
import { SessionTagDots } from "#src/features/shell/tags/sidebar-tags-bar.tsx";
import { ImportedSourceBadge } from "#src/features/shell/tags/source-badge.tsx";
import { scrambleChatTitle } from "#src/sync/streamer-mode.ts";

type VtStyle = CSSProperties & { readonly viewTransitionName?: string };

export type TopicRowContext = {
  readonly activeSessionId: string;
  readonly draftIds: ReadonlySet<string>;
  readonly tagsById: ReadonlyMap<string, Tag>;
  readonly streamerMode: boolean;
  readonly touchMode: boolean;
  readonly scopedVtSupported: boolean;
  readonly onCloseSidebar: () => void;
  readonly onPrefetchSession: (sessionId: string) => void;
  readonly onOpenActions: (topic: SessionMeta) => void;
  readonly actions: ChatActionHandlers;
};

function chatVtStyle(id: string, enabled: boolean): VtStyle | undefined {
  const clean = enabled ? id.replaceAll(/[^\w-]/gu, "") : "";
  return clean === ""
    ? undefined
    : { viewTransitionName: `iris-chat-${clean}` };
}

function TopicNavRow(props: TopicRowContext & { readonly topic: SessionMeta }) {
  const { topic, actions, touchMode, streamerMode } = props;
  const displayTitle = streamerMode ? scrambleChatTitle(topic.id) : topic.title;
  const prefetch = () => {
    props.onPrefetchSession(topic.id);
  };
  const subtitle = touchMode ? (
    topic.pendingApprovalCount > 0 ? (
      <span className="iris-nav-subtitle iris-nav-subtitle-warn">
        Waiting for approval
      </span>
    ) : topic.activeStreamId === null ? null : (
      <span className="iris-nav-subtitle">Responding…</span>
    )
  ) : null;
  const linkNode = (
    <Link
      to="/c/$sessionId"
      params={{ sessionId: topic.id }}
      className="iris-nav-link"
      aria-current={props.activeSessionId === topic.id ? "page" : undefined}
      data-iris-tooltip={streamerMode ? topic.title : undefined}
      onClick={props.onCloseSidebar}
      onMouseEnter={prefetch}
      onFocus={prefetch}
    >
      <span className="iris-nav-copy">
        <span className="iris-nav-title">{displayTitle}</span>
        {subtitle}
      </span>
      <span className="iris-nav-indicators">
        <SessionTagDots tagIds={topic.tagIds} tagsById={props.tagsById} />
        <ImportedSourceBadge source={topic.externalSource} />
        <SessionActivityBadges
          running={topic.activeStreamId !== null}
          approvalCount={topic.pendingApprovalCount}
        />
        {topic.unreadCount > 0 ? (
          <span className="iris-nav-badge iris-nav-badge-warn">
            {topic.unreadCount}
          </span>
        ) : props.draftIds.has(topic.id) ? (
          <span className="iris-pill">Draft</span>
        ) : null}
      </span>
    </Link>
  );
  return touchMode ? (
    <SwipeRevealTopicRow
      topic={topic}
      actions={actions}
      onOpenActions={props.onOpenActions}
    >
      {linkNode}
    </SwipeRevealTopicRow>
  ) : (
    <li
      className="iris-chat-vt-item"
      style={chatVtStyle(topic.id, props.scopedVtSupported)}
    >
      <ChatContextMenuRegion
        as="div"
        className="iris-nav-item"
        session={topic}
        {...actions}
      >
        {linkNode}
      </ChatContextMenuRegion>
    </li>
  );
}

export function TopicList({
  topics,
  ctx,
}: {
  readonly topics: readonly SessionMeta[];
  readonly ctx: TopicRowContext;
}) {
  return (
    <ul className="iris-nav-group" role="list">
      {topics.map((t) => (
        <TopicNavRow key={t.id} topic={t} {...ctx} />
      ))}
    </ul>
  );
}
