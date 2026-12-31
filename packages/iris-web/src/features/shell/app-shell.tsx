import { useCallback, type CSSProperties, type ReactNode } from "react";
import {
  MobileDrawer,
  MobileDrawerEdgeSwipe,
} from "#src/features/mobile/mobile-drawer.tsx";
import {
  useIsCompactViewport,
  useVisualViewportCssVar,
} from "#src/features/mobile/mobile-hooks.ts";
import { PwaStatusBanners } from "#src/features/mobile/pwa-banners.tsx";
import { ToastStack } from "#src/features/mobile/toast-stack.tsx";
import {
  useIosNavigation,
  type NavigateSession,
} from "#src/features/mobile/use-ios-navigation.ts";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import {
  MacOsPromptBanner,
  useMacOsPromptAlerts,
} from "#src/features/shell/macos-prompt-banner.tsx";
import { ShellActionsProvider } from "#src/features/shell/shell-actions-context.tsx";
import { ShellDialogs } from "#src/features/shell/shell-dialogs.tsx";
import { SidebarNav } from "#src/features/shell/sidebar-nav.tsx";
import { TopBar } from "#src/features/shell/top-bar.tsx";
import { useChatManagementMutations } from "#src/features/shell/use-chat-management.ts";
import {
  useApprovalDocumentTitle,
  useDraftSessionIds,
  useGlobalShortcuts,
  useShellModalState,
  useShellQueries,
  useShellSlashEvents,
} from "#src/features/shell/use-shell-queries.ts";
import { WorkbenchProvider } from "#src/features/workbench/workbench-context.tsx";
import { WorkbenchPanel } from "#src/features/workbench/workbench-panel.tsx";
import { useStatusAnnouncements } from "#src/sync/announcer.ts";

type SidebarWidthStyle = CSSProperties & {
  readonly "--sidebar-width": string;
};

function closeFlag(setter: (value: boolean) => void): () => void {
  return setter.bind(undefined, false);
}

function clearValue(setter: (value: null) => void): () => void {
  return setter.bind(undefined, null);
}

function LiveStatusRegions(props: {
  readonly polite: string;
  readonly assertive: string;
}) {
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
      >
        {props.polite}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="visually-hidden"
      >
        {props.assertive}
      </div>
    </>
  );
}

function ShellMainLayout(props: {
  readonly activeSessionId: string;
  readonly nativeNavigationRef: ReturnType<typeof useIosNavigation>;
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
  const closeSidebar = closeFlag(ui.setSidebarOpen);
  const openApprovals = () => {
    ui.setApprovalsOpen(true);
  };

  const sidebarNode = (
    <SidebarNav
      activeSessionId={activeSessionId}
      homeSession={homeSession}
      topicSessions={topicSessions}
      draftIds={props.draftIds}
      sidebarOpen={ui.sidebarOpen}
      sidebarCollapsed={ui.sidebarCollapsed}
      sidebarWidth={ui.sidebarWidth}
      pendingCount={queries.pendingCount}
      macosPromptCount={queries.macosPrompts.length}
      hasKvm={queries.kvmEmbedUrl !== null}
      vaultUrl={queries.vaultUrl}
      vaultItemCount={queries.vaultItemCount}
      onCloseSidebar={closeSidebar}
      onCollapseSidebar={ui.toggleSidebarCollapsed}
      onResizeSidebarWidth={ui.setSidebarWidth}
      onResetSidebarWidth={ui.resetSidebarWidth}
      onResizeStateChange={ui.setSidebarResizing}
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
          activeUnreadCount={activeSession?.unreadCount ?? 0}
          isEmptyTopic={isEmptyTopic}
          sidebarOpen={ui.sidebarOpen}
          sidebarCollapsed={ui.sidebarCollapsed}
          pendingCount={queries.pendingCount}
          browserTabCount={queries.browserTabs.length}
          contextTokens={queries.contextTokens}
          contextXlThreshold={queries.contextXlThreshold}
          contextNearXl={queries.contextNearXl}
          billingSummary={queries.billingFooter}
          onToggleSidebar={() => {
            ui.setSidebarOpen((prev) => !prev);
          }}
          onExpandSidebar={ui.toggleSidebarCollapsed}
          onMarkActiveRead={props.onMarkActiveRead}
          onOpenContext={() => {
            ui.setUsageOpen(true);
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

export function AppShell({
  activeSessionId,
  pageTitle,
  onNavigateSession,
  children,
}: {
  readonly activeSessionId: string;
  readonly pageTitle: string;
  readonly onNavigateSession: NavigateSession;
  readonly children: ReactNode;
}) {
  const ui = useShellModalState();
  const nativeNavigationRef = useIosNavigation(
    activeSessionId,
    onNavigateSession,
    ui,
  );
  const draftIds = useDraftSessionIds();
  const announcements = useStatusAnnouncements();
  useVisualViewportCssVar();

  const queries = useShellQueries({
    activeSessionId,
    onHeartbeatRun: () => {
      ui.setSettingsOpen(false);
      onNavigateSession("home");
    },
  });
  const { heartbeatMutation, markReadMutation } = queries;
  const runHeartbeat = heartbeatMutation.mutate;

  const chatMutations = useChatManagementMutations({
    activeSessionId,
    onNavigateSession,
    onCloseDialogs: () => {
      ui.setRenamingSession(null);
      ui.setDeletingSession(null);
    },
  });

  const { setPaletteOpen, setSidebarOpen, setSettingsOpen, setShortcutsOpen } =
    ui;
  const handleTogglePalette = useCallback(() => {
    setPaletteOpen((prev) => !prev);
  }, [setPaletteOpen]);
  const handleOpenPalette = useCallback(() => {
    setPaletteOpen(true);
  }, [setPaletteOpen]);
  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, [setSettingsOpen]);
  const handleOpenShortcuts = useCallback(() => {
    setShortcutsOpen(true);
  }, [setShortcutsOpen]);
  const handleNewChat = useCallback(() => {
    setSidebarOpen(false);
    onNavigateSession("new");
  }, [onNavigateSession, setSidebarOpen]);
  const handleChordNavigate = useCallback(
    (target: "home" | "library" | "brain") => {
      setSidebarOpen(false);
      onNavigateSession(target);
    },
    [onNavigateSession, setSidebarOpen],
  );
  const handleStopStream = useCallback(() => {
    globalThis.dispatchEvent(new CustomEvent("iris:stop-active-stream"));
  }, []);
  const handleRunHeartbeat = useCallback(() => {
    runHeartbeat();
  }, [runHeartbeat]);

  useGlobalShortcuts({
    onTogglePalette: handleTogglePalette,
    onOpenPalette: handleOpenPalette,
    onNewChat: handleNewChat,
    onOpenSettings: handleOpenSettings,
    onOpenShortcuts: handleOpenShortcuts,
    onNavigateSession: handleChordNavigate,
    onStopActiveStream: handleStopStream,
    onToggleSidebarCollapsed: ui.toggleSidebarCollapsed,
  });
  useShellSlashEvents({ onRunHeartbeat: handleRunHeartbeat });
  useApprovalDocumentTitle(
    pageTitle,
    queries.pendingCount,
    queries.macosPrompts.length,
  );
  useMacOsPromptAlerts(queries.macosPrompts, ui.openKvm);

  const activeSession = queries.sessions.find((s) => s.id === activeSessionId);
  const openApprovals = () => {
    ui.setApprovalsOpen(true);
  };

  const chatActions: ChatActionHandlers = {
    onRenameChat: ui.setRenamingSession,
    onTogglePinChat: (session) => {
      chatMutations.pinMutation.mutate({
        sessionId: session.id,
        pinned: !session.pinned,
      });
    },
    onToggleArchiveChat: (session) => {
      chatMutations.archiveMutation.mutate({
        sessionId: session.id,
        archived: session.archivedAt === null,
      });
    },
    onDeleteChat: ui.setDeletingSession,
  };

  return (
    <WorkbenchProvider
      onOpenKvm={ui.openKvm}
      hasKvm={queries.kvmEmbedUrl !== null}
    >
      <a href="#main-heading" className="skip-link visually-hidden">
        Skip to conversation
      </a>

      <ShellMainLayout
        activeSessionId={activeSessionId}
        nativeNavigationRef={nativeNavigationRef}
        pageTitle={pageTitle}
        queries={queries}
        ui={ui}
        draftIds={draftIds}
        onMarkActiveRead={() => {
          if (activeSession !== undefined) {
            markReadMutation.mutate({
              sessionId: activeSession.id,
              lastReadSeq: activeSession.lastSeq,
            });
          }
        }}
        onOpenPalette={handleOpenPalette}
        onNewChat={handleNewChat}
        chatActions={chatActions}
      >
        <ShellActionsProvider onOpenApprovals={openApprovals}>
          {children}
        </ShellActionsProvider>
      </ShellMainLayout>

      <LiveStatusRegions
        polite={announcements.polite}
        assertive={announcements.assertive}
      />

      <ToastStack />

      <ShellDialogs
        activeSessionId={activeSessionId}
        sessions={queries.sessions}
        kvmOpen={ui.kvmOpen}
        kvmRestoreNonce={ui.kvmRestoreNonce}
        kvmEmbedUrl={queries.kvmEmbedUrl}
        approvalsOpen={ui.approvalsOpen}
        targetApprovalId={ui.targetApprovalId}
        vaultUrl={queries.vaultUrl}
        paletteOpen={ui.paletteOpen}
        settingsOpen={ui.settingsOpen}
        shortcutsOpen={ui.shortcutsOpen}
        renamingSession={ui.renamingSession}
        deletingSession={ui.deletingSession}
        usageOpen={ui.usageOpen}
        renamePending={chatMutations.renameMutation.isPending}
        deletePending={chatMutations.deleteMutation.isPending}
        chatActions={chatActions}
        onCloseKvm={closeFlag(ui.setKvmOpen)}
        onCloseApprovals={ui.closeApprovals}
        onClosePalette={closeFlag(ui.setPaletteOpen)}
        onCloseSettings={closeFlag(ui.setSettingsOpen)}
        onCloseShortcuts={closeFlag(ui.setShortcutsOpen)}
        onCloseRename={clearValue(ui.setRenamingSession)}
        onCloseDelete={clearValue(ui.setDeletingSession)}
        onCloseUsage={closeFlag(ui.setUsageOpen)}
        onNavigateSession={onNavigateSession}
        onNewChat={handleNewChat}
        onOpenContext={() => {
          ui.setUsageOpen(true);
        }}
        onOpenKvm={ui.openKvm}
        onOpenApprovals={openApprovals}
        onOpenSettings={handleOpenSettings}
        onOpenShortcuts={handleOpenShortcuts}
        onRunHeartbeat={handleRunHeartbeat}
        onConfirmRename={(sessionId, title) => {
          chatMutations.renameMutation.mutate({ sessionId, title });
        }}
        onConfirmDelete={(sessionId) => {
          chatMutations.deleteMutation.mutate(sessionId);
        }}
      />
    </WorkbenchProvider>
  );
}
