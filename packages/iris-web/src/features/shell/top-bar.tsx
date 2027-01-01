import {
  Activity,
  ChevronDown,
  Menu,
  PanelLeftOpen,
  Search,
  ShieldAlert,
  SquarePen,
} from "lucide-react";
import { useState } from "react";
import { MobileContextRingButton } from "#src/features/mobile/mobile-composer-chrome.tsx";
import {
  useIsCoarsePointer,
  useIsMobileViewport,
} from "#src/features/mobile/mobile-hooks.ts";
import { MobileChatActionsSheet } from "#src/features/mobile/mobile-sheet.tsx";
import { ChatContextMenuRegion } from "#src/features/shell/chat-actions-menu.tsx";
import { ImportedSourceBadge } from "#src/features/shell/tags/source-badge.tsx";
import {
  TopBarContextButton,
  TopBarHintButton,
  TopBarStatusPills,
  TopBarTopicTags,
  type TopBarProps,
} from "#src/features/shell/topbar/top-bar-parts.tsx";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";

function TopBarTitle(
  props: TopBarProps & {
    readonly isMobile: boolean;
    readonly sheetOpen: boolean;
    readonly onOpenSheet: () => void;
  },
) {
  const { pageTitle, activeTopic } = props;
  if (props.activeSessionId === "new")
    return (
      <h1 id="main-heading" tabIndex={-1} className="visually-hidden">
        {pageTitle}
      </h1>
    );
  const heading = (
    <h1 id="main-heading" tabIndex={-1} className="iris-page-heading">
      {pageTitle}
    </h1>
  );
  if (activeTopic === undefined) {
    const showHeartbeat =
      props.activeSessionId === "home" && props.heartbeatLive?.running === true;
    return (
      <div className="iris-topbar-title-group">
        {heading}
        {showHeartbeat ? (
          <span
            className="iris-hb-topbar-pill"
            role="status"
            data-iris-tooltip="Proactive heartbeat check in progress (msgs, mail, calendar, tasks)"
          >
            <Activity size={12} className="iris-hb-pulse" aria-hidden="true" />
            <span>Heartbeat running</span>
          </span>
        ) : null}
      </div>
    );
  }
  const titleHeading = (
    <>
      {heading}
      {activeTopic.archivedAt !== null && (
        <span className="iris-pill">Archived</span>
      )}
    </>
  );
  if (props.isMobile) {
    return (
      <button
        type="button"
        className="iris-topbar-title-btn"
        aria-label={`${pageTitle} actions`}
        aria-haspopup="dialog"
        aria-expanded={props.sheetOpen}
        onClick={props.onOpenSheet}
      >
        {titleHeading}
        <ImportedSourceBadge source={activeTopic.externalSource} />
        <ChevronDown
          size={14}
          aria-hidden="true"
          className="iris-topbar-title-chevron"
        />
      </button>
    );
  }
  return (
    <div className="iris-topbar-topic-bar">
      <ChatContextMenuRegion
        as="div"
        className="iris-topbar-title-group"
        session={activeTopic}
        {...props.chatActions}
      >
        {titleHeading}
      </ChatContextMenuRegion>
      <ImportedSourceBadge source={activeTopic.externalSource} />
      <TopBarTopicTags
        topic={activeTopic}
        tags={props.tags}
        onEditTags={props.chatActions.onEditTags}
      />
    </div>
  );
}

function TopBarRight(
  props: TopBarProps & {
    readonly isMobile: boolean;
    readonly useSearchIcon: boolean;
    readonly showNewChat: boolean;
    readonly showContextBtn: boolean;
    readonly onOpenBrowserLive: () => void;
  },
) {
  return (
    <div
      className={
        props.isMobile
          ? "iris-topbar-right iris-topbar-pill-group iris-topbar-pill-right"
          : "iris-topbar-right"
      }
    >
      <TopBarStatusPills {...props} />
      {props.showContextBtn ? (
        props.isMobile ? (
          <MobileContextRingButton
            contextTokens={props.contextTokens}
            contextXlThreshold={props.contextXlThreshold}
            contextNearXl={props.contextNearXl}
            onOpenContext={() => {
              props.onOpenContext();
            }}
          />
        ) : (
          <TopBarContextButton {...props} />
        )
      ) : null}
      {props.isMobile ? (
        <TopBarHintButton
          label="Search chats"
          hint="Search"
          useHint={false}
          onClick={props.onOpenPalette}
        >
          <Search size={17} aria-hidden="true" />
        </TopBarHintButton>
      ) : null}
      {props.showNewChat ? (
        <TopBarHintButton
          label="New chat"
          hint="New chat (⌘⇧O)"
          useHint={!props.useSearchIcon}
          onClick={props.onNewChat}
        >
          <SquarePen size={17} aria-hidden="true" />
        </TopBarHintButton>
      ) : null}
    </div>
  );
}

export function TopBar(props: TopBarProps) {
  const { openWorkbench } = useWorkbench();
  const isMobile = useIsMobileViewport();
  const isCoarse = useIsCoarsePointer();
  const [sheetOpen, setSheetOpen] = useState(false);
  const { activeSessionId: sid } = props;
  const isUtilityPage = sid === "library" || sid === "brain";
  const showNewChat =
    !isUtilityPage &&
    sid !== "new" &&
    !props.isEmptyTopic &&
    (isMobile || props.sidebarCollapsed);
  const useSearchIcon = isMobile || isCoarse;
  const sideCls = isMobile
    ? "iris-topbar-left iris-topbar-pill-group iris-topbar-pill-left"
    : "iris-topbar-left";
  return (
    <>
      <div className="iris-topbar-sticky">
        <header className="iris-topbar">
          <div className={sideCls}>
            <button
              type="button"
              className="iris-icon-btn iris-sidebar-toggle"
              aria-label={props.sidebarOpen ? "Close sidebar" : "Open sidebar"}
              aria-expanded={props.sidebarOpen}
              onClick={props.onToggleSidebar}
            >
              <Menu size={18} aria-hidden="true" />
            </button>
            {props.sidebarCollapsed ? (
              <TopBarHintButton
                className="iris-sidebar-expand-btn"
                label="Expand sidebar"
                hint="Expand sidebar (⌘\)"
                useHint={!useSearchIcon}
                onClick={props.onExpandSidebar}
              >
                <PanelLeftOpen size={17} aria-hidden="true" />
              </TopBarHintButton>
            ) : null}
            {props.pendingCount > 0 && (isMobile || props.sidebarCollapsed) ? (
              <button
                type="button"
                className="iris-global-approval-pill"
                aria-label={`${String(props.pendingCount)} global pending approvals`}
                data-iris-tooltip="Global approvals across all chats"
                onClick={props.onOpenApprovals}
              >
                <ShieldAlert size={13} aria-hidden="true" />
                <span>{props.pendingCount}</span>
              </button>
            ) : null}
            <TopBarTitle
              {...props}
              isMobile={isMobile}
              sheetOpen={sheetOpen}
              onOpenSheet={() => {
                setSheetOpen(true);
              }}
            />
          </div>
          <TopBarRight
            {...props}
            isMobile={isMobile}
            useSearchIcon={useSearchIcon}
            showNewChat={showNewChat}
            showContextBtn={!isUtilityPage}
            onOpenBrowserLive={() => {
              openWorkbench({ kind: "browser_live" });
            }}
          />
        </header>
      </div>
      {isMobile && props.activeTopic !== undefined ? (
        <MobileChatActionsSheet
          open={sheetOpen}
          topic={props.activeTopic}
          onClose={() => {
            setSheetOpen(false);
          }}
          chatActions={props.chatActions}
        />
      ) : null}
    </>
  );
}
