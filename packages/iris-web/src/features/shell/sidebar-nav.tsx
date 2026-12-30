import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Archive, ChevronRight, PanelLeftClose, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ImportedSourceBadge } from "#src/features/import/import-badge.tsx";
import {
  useIsCoarsePointer,
  useIsCompactViewport,
} from "#src/features/mobile/mobile-hooks.ts";
import { MobileChatActionsSheet } from "#src/features/mobile/mobile-sheet.tsx";
import { SwipeRevealTopicRow } from "#src/features/mobile/swipe-reveal-row.tsx";
import {
  ChatContextMenuRegion,
  useScopedChatActions,
  type ChatActionHandlers,
} from "#src/features/shell/chat-actions-menu.tsx";
import { IrisMark } from "#src/features/shell/menu-hooks.tsx";
import { groupSessionsByRecency } from "#src/features/shell/sidebar-groups.ts";
import {
  SessionActivityBadges,
  SidebarPrimaryNav,
  SidebarResizeHandle,
  SidebarWorkspaceFooter,
  type SidebarFooterProps,
  type SidebarResizeProps,
} from "#src/features/shell/sidebar-primary.tsx";
import { useTRPC } from "#src/sync/trpc.ts";
import { supportsScopedViewTransition } from "#src/sync/view-transitions.ts";

const PREFETCH_STALE_TIME_MS = 10_000;
const ARCHIVE_PAGE_SIZE = 40;

type VtStyle = CSSProperties & { readonly viewTransitionName?: string };

type TopicRowContext = {
  readonly activeSessionId: string;
  readonly draftIds: ReadonlySet<string>;
  readonly touchMode: boolean;
  readonly scopedVtSupported: boolean;
  readonly onCloseSidebar: () => void;
  readonly onPrefetchSession: (sessionId: string) => void;
  readonly onOpenActions: (topic: SessionMeta) => void;
  readonly actions: ChatActionHandlers;
};

type SidebarNavProps = ChatActionHandlers &
  SidebarFooterProps &
  SidebarResizeProps & {
    readonly homeSession: SessionMeta | undefined;
    readonly topicSessions: readonly SessionMeta[];
    readonly draftIds: ReadonlySet<string>;
    readonly sidebarOpen: boolean;
    readonly sidebarCollapsed: boolean;
    readonly onCollapseSidebar: () => void;
  };

function chatVtStyle(id: string, enabled: boolean): VtStyle | undefined {
  const clean = enabled ? id.replaceAll(/[^\w-]/gu, "") : "";
  return clean === ""
    ? undefined
    : { viewTransitionName: `iris-chat-${clean}` };
}

function isHomeLinkTarget(
  target: EventTarget | null,
  related?: EventTarget | null,
): boolean {
  const link = target instanceof Element ? target.closest("a[href='/']") : null;
  return link !== null && !(related instanceof Node && link.contains(related));
}

function TopicNavRow(props: TopicRowContext & { readonly topic: SessionMeta }) {
  const { topic, actions, touchMode } = props;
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
      onClick={props.onCloseSidebar}
      onMouseEnter={prefetch}
      onFocus={prefetch}
    >
      <span className="iris-nav-copy">
        <span className="iris-nav-title">{topic.title}</span>
        {subtitle}
      </span>
      <span className="iris-nav-indicators">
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

function renderTopicList(topics: readonly SessionMeta[], ctx: TopicRowContext) {
  return (
    <ul className="iris-nav-group" role="list">
      {topics.map((t) => (
        <TopicNavRow key={t.id} topic={t} {...ctx} />
      ))}
    </ul>
  );
}

export function selectVisibleArchivedTopics<T extends { readonly id: string }>(
  archivedTopics: readonly T[],
  visibleCount: number,
  activeSessionId: string,
): readonly T[] {
  const slice = archivedTopics.slice(0, visibleCount);
  const active = archivedTopics.find((t) => t.id === activeSessionId);
  return active === undefined || slice.some((t) => t.id === active.id)
    ? slice
    : [active, ...slice];
}

function ArchivedTopicsSection({
  archivedTopics,
  ...ctx
}: TopicRowContext & { readonly archivedTopics: readonly SessionMeta[] }) {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(ARCHIVE_PAGE_SIZE);
  if (archivedTopics.length === 0) return null;
  const visible = archivedOpen
    ? selectVisibleArchivedTopics(
        archivedTopics,
        visibleCount,
        ctx.activeSessionId,
      )
    : [];
  const remaining = archivedTopics.length - visible.length;
  return (
    <details
      className="iris-archived-section"
      onToggle={(e) => {
        const open = e.currentTarget.open;
        setArchivedOpen(open);
        if (!open) setVisibleCount(ARCHIVE_PAGE_SIZE);
      }}
    >
      <summary className="iris-nav-section-label iris-archived-summary">
        <ChevronRight
          size={12}
          aria-hidden="true"
          style={archivedOpen ? { transform: "rotate(90deg)" } : undefined}
        />
        <Archive size={12} aria-hidden="true" />
        <span>Archived ({archivedTopics.length})</span>
      </summary>
      {archivedOpen ? (
        <>
          {renderTopicList(visible, ctx)}
          {remaining > 0 ? (
            <button
              type="button"
              className="iris-sidebar-nav-btn"
              style={{ color: "var(--fg-muted)", fontSize: "0.78rem" }}
              onClick={() => {
                setVisibleCount((n) => n + ARCHIVE_PAGE_SIZE);
              }}
            >
              Show {Math.min(ARCHIVE_PAGE_SIZE, remaining)} more ({remaining}{" "}
              remaining)
            </button>
          ) : null}
        </>
      ) : null}
    </details>
  );
}

export function SidebarNav(props: SidebarNavProps) {
  const [sheetTopic, setSheetTopic] = useState<SessionMeta | null>(null);
  const navScrollRef = useRef<HTMLElement>(null);
  const scopedVtSupported = supportsScopedViewTransition();
  useEffect(() => {
    if (scopedVtSupported) {
      navScrollRef.current?.style.setProperty("view-transition-scope", "all");
    }
  }, [scopedVtSupported]);
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const prefetchSession = (sessionId: string) => {
    const opts = {
      ...trpc.sessions.get.queryOptions({ sessionId }),
      staleTime: PREFETCH_STALE_TIME_MS,
    };
    void (async () => {
      try {
        await queryClient.query(opts);
      } catch {
        /* ignore */
      }
    })();
  };
  const prefetchHome = () => {
    prefetchSession("home");
  };
  const isCompact = useIsCompactViewport();
  const touchMode = useIsCoarsePointer() || isCompact;
  const topics = props.topicSessions;
  const pinnedTopics = topics.filter((s) => s.archivedAt === null && s.pinned);
  const recencyGroups = groupSessionsByRecency(topics);
  const archivedTopics = topics.filter((s) => s.archivedAt !== null);
  const { actions, sheetChatActions } = useScopedChatActions(
    navScrollRef,
    props,
    (close) => {
      setSheetTopic(null);
      if (close) props.onCloseSidebar();
    },
  );
  const listContext: TopicRowContext = {
    activeSessionId: props.activeSessionId,
    draftIds: props.draftIds,
    touchMode,
    scopedVtSupported,
    onCloseSidebar: props.onCloseSidebar,
    onPrefetchSession: prefetchSession,
    onOpenActions: setSheetTopic,
    actions,
  };
  return (
    <aside
      className="iris-sidebar"
      data-open={props.sidebarOpen ? "true" : "false"}
      aria-label="Conversation sidebar"
    >
      <div className="iris-sidebar-header">
        <Link
          to="/"
          className="iris-brand"
          onClick={props.onCloseSidebar}
          onMouseEnter={prefetchHome}
          onFocus={prefetchHome}
        >
          <IrisMark size={20} />
          <span>Iris</span>
        </Link>
        <div className="iris-sidebar-actions">
          <button
            type="button"
            className="iris-icon-btn iris-sidebar-collapse-btn"
            aria-label="Collapse sidebar"
            title="Collapse sidebar (⌘\)"
            onClick={props.onCollapseSidebar}
          >
            <PanelLeftClose size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="iris-icon-btn iris-drawer-close-btn"
            aria-label="Close menu"
            onClick={props.onCloseSidebar}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        style={{ display: "contents" }}
        onMouseOver={(e) => {
          if (isHomeLinkTarget(e.target, e.relatedTarget)) prefetchHome();
        }}
        onFocus={(e) => {
          if (isHomeLinkTarget(e.target)) prefetchHome();
        }}
      >
        <SidebarPrimaryNav {...props} />
      </div>
      <nav ref={navScrollRef} aria-label="Chats" className="iris-nav-scroll">
        {pinnedTopics.length > 0 ? (
          <>
            <div className="iris-nav-section-label">Pinned</div>
            {renderTopicList(pinnedTopics, listContext)}
          </>
        ) : null}
        {recencyGroups.length === 0 ? (
          <>
            <div className="iris-nav-section-label">Recents</div>
            <p className="iris-nav-empty">No topic chats yet.</p>
          </>
        ) : (
          recencyGroups.map((group) => (
            <div key={group.label} className="iris-recency-group">
              <div className="iris-nav-section-label">{group.label}</div>
              {renderTopicList(group.sessions, listContext)}
            </div>
          ))
        )}
        <ArchivedTopicsSection
          archivedTopics={archivedTopics}
          {...listContext}
        />
      </nav>
      <SidebarWorkspaceFooter {...props} />
      {touchMode ? (
        <MobileChatActionsSheet
          open={sheetTopic !== null}
          topic={sheetTopic ?? undefined}
          onClose={() => {
            setSheetTopic(null);
          }}
          chatActions={sheetChatActions}
        />
      ) : null}
      {!isCompact && !props.sidebarCollapsed ? (
        <SidebarResizeHandle {...props} />
      ) : null}
    </aside>
  );
}
