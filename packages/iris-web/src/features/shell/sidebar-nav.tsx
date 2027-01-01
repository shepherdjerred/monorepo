import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Archive, ChevronRight, EyeOff, PanelLeftClose, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useIsCoarsePointer,
  useIsCompactViewport,
} from "#src/features/mobile/mobile-hooks.ts";
import { MobileChatActionsSheet } from "#src/features/mobile/mobile-sheet.tsx";
import {
  useScopedChatActions,
  type ChatActionHandlers,
} from "#src/features/shell/chat-actions-menu.tsx";
import { IrisMark } from "#src/features/shell/menu-hooks.tsx";
import type { HeartbeatLiveState } from "#src/features/shell/shell-actions-context.tsx";
import { groupSessionsByRecency } from "#src/features/shell/sidebar-groups.ts";
import {
  SidebarPrimaryNav,
  SidebarWorkspaceFooter,
  type SidebarFooterProps,
} from "#src/features/shell/sidebar-primary.tsx";
import {
  SidebarResizeHandle,
  type SidebarResizeProps,
} from "#src/features/shell/sidebar/sidebar-resize-handle.tsx";
import {
  TopicList,
  type TopicRowContext,
} from "#src/features/shell/sidebar/sidebar-topic-row.tsx";
import { SidebarTagsFilterBar } from "#src/features/shell/tags/sidebar-tags-bar.tsx";
import { setStreamerMode, useStreamerMode } from "#src/sync/streamer-mode.ts";
import { useTRPC } from "#src/sync/trpc.ts";
import { supportsScopedViewTransition } from "#src/sync/view-transitions.ts";

const PREFETCH_STALE_TIME_MS = 10_000;
const ARCHIVE_PAGE_SIZE = 40;

type SidebarNavProps = ChatActionHandlers &
  SidebarFooterProps &
  SidebarResizeProps & {
    readonly homeSession: SessionMeta | undefined;
    readonly topicSessions: readonly SessionMeta[];
    readonly tags: readonly Tag[];
    readonly selectedTagIds: readonly string[];
    readonly draftIds: ReadonlySet<string>;
    readonly heartbeatLive: HeartbeatLiveState;
    readonly sidebarOpen: boolean;
    readonly sidebarCollapsed: boolean;
    readonly onCollapseSidebar: () => void;
    readonly onOpenPalette: () => void;
    readonly onToggleTagFilter: (tagId: string) => void;
    readonly onClearTagFilter: () => void;
    readonly onOpenManageTags: () => void;
  };

function isHomeLinkTarget(
  target: EventTarget | null,
  related?: EventTarget | null,
): boolean {
  const link = target instanceof Element ? target.closest("a[href='/']") : null;
  return link !== null && !(related instanceof Node && link.contains(related));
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
          <TopicList topics={visible} ctx={ctx} />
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

function SidebarHeader({
  streamerMode,
  onCloseSidebar,
  onCollapseSidebar,
  onPrefetchHome,
}: {
  readonly streamerMode: boolean;
  readonly onCloseSidebar: () => void;
  readonly onCollapseSidebar: () => void;
  readonly onPrefetchHome: () => void;
}) {
  return (
    <div className="iris-sidebar-header">
      <Link
        to="/"
        className="iris-brand"
        onClick={onCloseSidebar}
        onMouseEnter={onPrefetchHome}
        onFocus={onPrefetchHome}
      >
        <IrisMark size={20} />
        <span>Iris</span>
      </Link>
      <div className="iris-sidebar-actions">
        {streamerMode ? (
          <button
            type="button"
            className="iris-icon-btn iris-streamer-indicator-btn"
            aria-label="Turn off Streamer Mode"
            data-iris-tooltip="Streamer mode active · hover titles to decode · click to disable"
            onClick={() => {
              setStreamerMode(false);
            }}
          >
            <EyeOff size={14} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="iris-icon-btn iris-sidebar-collapse-btn"
          aria-label="Collapse sidebar"
          data-iris-tooltip="Collapse sidebar (⌘\)"
          onClick={onCollapseSidebar}
        >
          <PanelLeftClose size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="iris-icon-btn iris-drawer-close-btn"
          aria-label="Close menu"
          onClick={onCloseSidebar}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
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
  const streamerMode = useStreamerMode();
  const tagsById = useMemo(
    () => new Map(props.tags.map((tag) => [tag.id, tag])),
    [props.tags],
  );
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of props.topicSessions) {
      if (session.archivedAt !== null) continue;
      for (const id of session.tagIds) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [props.topicSessions]);
  const filteredTopics = useMemo(() => {
    if (props.selectedTagIds.length === 0) return props.topicSessions;
    return props.topicSessions.filter((session) =>
      props.selectedTagIds.every((tagId) => session.tagIds.includes(tagId)),
    );
  }, [props.topicSessions, props.selectedTagIds]);
  const pinnedTopics = filteredTopics.filter(
    (s) => s.archivedAt === null && s.pinned,
  );
  const recencyGroups = groupSessionsByRecency(filteredTopics);
  const archivedTopics = filteredTopics.filter((s) => s.archivedAt !== null);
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
    tagsById,
    streamerMode,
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
      <SidebarHeader
        streamerMode={streamerMode}
        onCloseSidebar={props.onCloseSidebar}
        onCollapseSidebar={props.onCollapseSidebar}
        onPrefetchHome={prefetchHome}
      />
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
      <SidebarTagsFilterBar
        tags={props.tags}
        tagCounts={tagCounts}
        selectedTagIds={props.selectedTagIds}
        onToggleTagFilter={props.onToggleTagFilter}
        onClearTagFilter={props.onClearTagFilter}
        onOpenManageTags={props.onOpenManageTags}
      />
      <nav ref={navScrollRef} aria-label="Chats" className="iris-nav-scroll">
        {pinnedTopics.length > 0 ? (
          <>
            <div className="iris-nav-section-label">Pinned</div>
            <TopicList topics={pinnedTopics} ctx={listContext} />
          </>
        ) : null}
        {recencyGroups.length === 0 ? (
          <>
            <div className="iris-nav-section-label">Recents</div>
            <p className="iris-nav-empty">
              {props.selectedTagIds.length > 0
                ? "No chats match the selected tags."
                : "No topic chats yet."}
            </p>
          </>
        ) : (
          recencyGroups.map((group) => (
            <div key={group.label} className="iris-recency-group">
              <div className="iris-nav-section-label">{group.label}</div>
              <TopicList topics={group.sessions} ctx={listContext} />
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
