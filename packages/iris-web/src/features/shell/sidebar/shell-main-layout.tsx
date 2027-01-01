import type { CSSProperties, ReactNode } from "react";
import {
  MobileDrawer,
  MobileDrawerEdgeSwipe,
} from "#src/features/mobile/mobile-drawer.tsx";
import { useIsCompactViewport } from "#src/features/mobile/mobile-hooks.ts";
import { PwaStatusBanners } from "#src/features/mobile/pwa-banners.tsx";
import type { useIosNavigation } from "#src/features/mobile/use-ios-navigation.ts";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import { MacOsPromptBanner } from "#src/features/shell/macos-prompt-banner.tsx";
import { SidebarNav } from "#src/features/shell/sidebar-nav.tsx";
import type { useShellModalState } from "#src/features/shell/sidebar/use-shell-modal-state.ts";
import { TopBar } from "#src/features/shell/top-bar.tsx";
import type { useShellQueries } from "#src/features/shell/use-shell-queries.ts";
import { WorkbenchPanel } from "#src/features/workbench/workbench-panel.tsx";

type SidebarWidthStyle = CSSProperties & {
  readonly "--sidebar-width": string;
};

export function ShellMainLayout(props: {
  readonly activeSessionId: string;
  readonly nativeNavigationRef?: ReturnType<typeof useIosNavigation>;
  readonly pageTitle: string;
  readonly queries: ReturnType<typeof useShellQueries>;
  readonly ui: ReturnType<typeof useShellModalState>;
  readonly draftIds: ReadonlySet<string>;
  readonly onMarkActiveRead: () => void;
  readonly onOpenPalette: () => void;
  readonly onNewChat: () => void;
  readonly chatActions: ChatActionHandlers;
  readonly children: ReactNode;
}) {
  const { activeSessionId, pageTitle, queries, ui } = props;
  const isCompact = useIsCompactViewport();
  const homeSession = queries.sessions.find((s) => s.kind === "home");
  const topicSessions = queries.sessions.filter((s) => s.kind === "topic");
  const activeTopic = topicSessions.find((s) => s.id === activeSessionId);
  const activeSession =
    activeTopic ?? (activeSessionId === "home" ? homeSession : undefined);
  const isEmptyTopic = activeSessionId === "new" || activeTopic?.lastSeq === 0;
  const totalBadgeCount =
    queries.pendingCount +
    queries.macosPrompts.length +
    queries.sessions.reduce((acc, s) => acc + s.unreadCount, 0);
  const closeSidebar = () => {
    ui.setSidebarOpen(false);
  };
  const openApprovals = () => {
    ui.setApprovalsOpen(true);
  };

  const sidebarNode = (
    <SidebarNav
      activeSessionId={activeSessionId}
      homeSession={homeSession}
      topicSessions={topicSessions}
      tags={queries.tags}
      selectedTagIds={ui.selectedTagIds}
      draftIds={props.draftIds}
      sidebarOpen={ui.sidebarOpen}
      sidebarCollapsed={ui.sidebarCollapsed}
      sidebarWidth={ui.sidebarWidth}
      pendingCount={queries.pendingCount}
      heartbeatLive={queries.heartbeatLive}
      macosPromptCount={queries.macosPrompts.length}
      hasKvm={queries.kvmEmbedUrl !== null}
      vaultUrl={queries.vaultUrl}
      vaultItemCount={queries.vaultItemCount}
      onCloseSidebar={closeSidebar}
      onCollapseSidebar={ui.toggleSidebarCollapsed}
      onOpenPalette={props.onOpenPalette}
      onResizeSidebarWidth={ui.setSidebarWidth}
      onResetSidebarWidth={ui.resetSidebarWidth}
      onResizeStateChange={ui.setSidebarResizing}
      onToggleTagFilter={ui.toggleTagFilter}
      onClearTagFilter={ui.clearTagFilter}
      onOpenManageTags={() => {
        ui.setManageTagsOpen(true);
      }}
      onOpenSettings={() => {
        ui.setSettingsOpen(true);
      }}
      onOpenApprovals={openApprovals}
      onOpenKvm={ui.openKvm}
      {...props.chatActions}
    />
  );

  const shellStyle: SidebarWidthStyle = {
    "--sidebar-width": `${String(ui.sidebarWidth)}px`,
  };

  return (
    <div
      ref={props.nativeNavigationRef}
      className="iris-shell"
      data-sidebar-collapsed={ui.sidebarCollapsed ? "true" : "false"}
      data-sidebar-resizing={ui.sidebarResizing ? "true" : "false"}
      style={shellStyle}
    >
      {isCompact ? (
        <>
          <MobileDrawer open={ui.sidebarOpen} onClose={closeSidebar}>
            {sidebarNode}
          </MobileDrawer>
          <MobileDrawerEdgeSwipe
            enabled={!ui.sidebarOpen}
            onOpen={() => {
              ui.setSidebarOpen(true);
            }}
          />
        </>
      ) : (
        sidebarNode
      )}
      <div className="iris-main-column">
        <TopBar
          activeSessionId={activeSessionId}
          pageTitle={pageTitle}
          activeTopic={activeTopic}
          tags={queries.tags}
          activeUnreadCount={activeSession?.unreadCount ?? 0}
          isEmptyTopic={isEmptyTopic}
          sidebarOpen={ui.sidebarOpen}
          sidebarCollapsed={ui.sidebarCollapsed}
          pendingCount={queries.pendingCount}
          browserTabCount={queries.browserTabs.length}
          contextTokens={queries.contextTokens}
          contextXlThreshold={queries.contextXlThreshold}
          contextNearXl={queries.contextNearXl}
          providerLimits={queries.providerLimits}
          heartbeatLive={queries.heartbeatLive}
          onToggleSidebar={() => {
            ui.setSidebarOpen((prev) => !prev);
          }}
          onExpandSidebar={ui.toggleSidebarCollapsed}
          onMarkActiveRead={props.onMarkActiveRead}
          onOpenContext={(opts) => {
            ui.openUsage(opts);
          }}
          onOpenApprovals={openApprovals}
          onOpenPalette={props.onOpenPalette}
          onNewChat={props.onNewChat}
          chatActions={props.chatActions}
        />
        <MacOsPromptBanner
          prompts={queries.macosPrompts}
          hasKvm={queries.kvmEmbedUrl !== null}
          onOpenKvm={ui.openKvm}
        />
        <PwaStatusBanners badgeCount={totalBadgeCount} />
        <div className="iris-workspace-body iris-workspace-split">
          {props.children}
          <WorkbenchPanel />
        </div>
      </div>
    </div>
  );
}
