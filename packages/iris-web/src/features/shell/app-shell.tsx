import { useCallback, type ReactNode } from "react";
import { useVisualViewportCssVar } from "#src/features/mobile/mobile-hooks.ts";
import { ToastStack } from "#src/features/mobile/toast-stack.tsx";
import {
  useIosNavigation,
  type NavigateSession,
} from "#src/features/mobile/use-ios-navigation.ts";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import { IrisTooltipHost } from "#src/features/shell/iris-tooltip.tsx";
import { useMacOsPromptAlerts } from "#src/features/shell/macos-prompt-banner.tsx";
import { ShellActionsProvider } from "#src/features/shell/shell-actions-context.tsx";
import { ShellDialogs } from "#src/features/shell/shell-dialogs.tsx";
import { ShellMainLayout } from "#src/features/shell/sidebar/shell-main-layout.tsx";
import { useShellModalState } from "#src/features/shell/sidebar/use-shell-modal-state.ts";
import { useTagMutations } from "#src/features/shell/tags/use-tag-mutations.ts";
import { useChatManagementMutations } from "#src/features/shell/use-chat-management.ts";
import {
  useApprovalDocumentTitle,
  useDraftSessionIds,
  useGlobalShortcuts,
  useShellQueries,
  useShellSlashEvents,
} from "#src/features/shell/use-shell-queries.ts";
import { WorkbenchProvider } from "#src/features/workbench/workbench-context.tsx";
import { useStatusAnnouncements } from "#src/sync/announcer.ts";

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

function useAppShellCommandHandlers({
  ui,
  onNavigateSession,
  runHeartbeat,
}: {
  readonly ui: ReturnType<typeof useShellModalState>;
  readonly onNavigateSession: NavigateSession;
  readonly runHeartbeat: () => void;
}) {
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

  return {
    handleOpenPalette,
    handleOpenSettings,
    handleOpenShortcuts,
    handleNewChat,
    handleRunHeartbeat,
  };
}

function ConnectedShellDialogs({
  activeSessionId,
  queries,
  ui,
  chatMutations,
  tagMutations,
  chatActions,
  onNavigateSession,
  onNewChat,
  onOpenSettings,
  onOpenShortcuts,
  onRunHeartbeat,
}: {
  readonly activeSessionId: string;
  readonly queries: ReturnType<typeof useShellQueries>;
  readonly ui: ReturnType<typeof useShellModalState>;
  readonly chatMutations: ReturnType<typeof useChatManagementMutations>;
  readonly tagMutations: ReturnType<typeof useTagMutations>;
  readonly chatActions: ChatActionHandlers;
  readonly onNavigateSession: NavigateSession;
  readonly onNewChat: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onRunHeartbeat: () => void;
}) {
  const taggingSession =
    ui.taggingSessionId === null
      ? null
      : (queries.sessions.find((s) => s.id === ui.taggingSessionId) ?? null);

  return (
    <ShellDialogs
      activeSessionId={activeSessionId}
      sessions={queries.sessions}
      tags={queries.tags}
      kvmOpen={ui.kvmOpen}
      kvmRestoreNonce={ui.kvmRestoreNonce}
      kvmEmbedUrl={queries.kvmEmbedUrl}
      approvalsOpen={ui.approvalsOpen}
      targetApprovalId={ui.targetApprovalId}
      vaultUrl={queries.vaultUrl}
      paletteOpen={ui.paletteOpen}
      settingsOpen={ui.settingsOpen}
      shortcutsOpen={ui.shortcutsOpen}
      manageTagsOpen={ui.manageTagsOpen}
      taggingSession={taggingSession}
      renamingSession={ui.renamingSession}
      deletingSession={ui.deletingSession}
      usageOpen={ui.usageOpen}
      usageExpandGlobal={ui.usageExpandGlobal}
      renamePending={chatMutations.renameMutation.isPending}
      deletePending={chatMutations.deleteMutation.isPending}
      tagPending={tagMutations.pending}
      chatActions={chatActions}
      onCloseKvm={closeFlag(ui.setKvmOpen)}
      onCloseApprovals={ui.closeApprovals}
      onClosePalette={closeFlag(ui.setPaletteOpen)}
      onCloseSettings={closeFlag(ui.setSettingsOpen)}
      onCloseShortcuts={closeFlag(ui.setShortcutsOpen)}
      onCloseManageTags={closeFlag(ui.setManageTagsOpen)}
      onCloseChatTags={clearValue(ui.setTaggingSessionId)}
      onCloseRename={clearValue(ui.setRenamingSession)}
      onCloseDelete={clearValue(ui.setDeletingSession)}
      onCloseUsage={ui.closeUsage}
      onNavigateSession={onNavigateSession}
      onNewChat={onNewChat}
      onOpenContext={() => {
        ui.openUsage();
      }}
      onOpenKvm={ui.openKvm}
      onOpenApprovals={() => {
        ui.setApprovalsOpen(true);
      }}
      onOpenManageTags={() => {
        ui.setManageTagsOpen(true);
      }}
      onOpenSettings={onOpenSettings}
      onOpenShortcuts={onOpenShortcuts}
      onRunHeartbeat={onRunHeartbeat}
      onConfirmRename={(sessionId, title) => {
        chatMutations.renameMutation.mutate({ sessionId, title });
      }}
      onConfirmDelete={(sessionId) => {
        chatMutations.deleteMutation.mutate(sessionId);
      }}
      onCreateTag={(input) => {
        tagMutations.createTagMutation.mutate(input);
      }}
      onUpdateTag={(input) => {
        tagMutations.updateTagMutation.mutate(input);
      }}
      onDeleteTag={(id) => {
        tagMutations.deleteTagMutation.mutate(id);
      }}
      onSetSessionTags={(sessionId, tagIds) => {
        tagMutations.setSessionTagsMutation.mutate({ sessionId, tagIds });
      }}
      onCreateAndApplyTag={(sessionId, input) => {
        const existing =
          queries.sessions.find((s) => s.id === sessionId)?.tagIds ?? [];
        tagMutations.createAndApplyTagMutation.mutate({
          sessionId,
          existingTagIds: existing,
          ...input,
        });
      }}
    />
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
  const chatMutations = useChatManagementMutations({
    activeSessionId,
    onNavigateSession,
    onCloseDialogs: () => {
      ui.setRenamingSession(null);
      ui.setDeletingSession(null);
    },
  });
  const tagMutations = useTagMutations();
  const commands = useAppShellCommandHandlers({
    ui,
    onNavigateSession,
    runHeartbeat: heartbeatMutation.mutate,
  });

  useApprovalDocumentTitle(
    pageTitle,
    queries.pendingCount,
    queries.macosPrompts.length,
  );
  useMacOsPromptAlerts(queries.macosPrompts, ui.openKvm);

  const activeSession = queries.sessions.find((s) => s.id === activeSessionId);
  const chatActions: ChatActionHandlers = {
    onRenameChat: ui.setRenamingSession,
    onEditTags: (session) => {
      ui.setTaggingSessionId(session.id);
    },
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
        onOpenPalette={commands.handleOpenPalette}
        onNewChat={commands.handleNewChat}
        chatActions={chatActions}
      >
        <ShellActionsProvider
          onOpenApprovals={() => {
            ui.setApprovalsOpen(true);
          }}
          onOpenUsage={ui.openUsage}
          providerLimits={queries.providerLimits}
          heartbeatLive={queries.heartbeatLive}
        >
          {children}
        </ShellActionsProvider>
      </ShellMainLayout>

      <LiveStatusRegions
        polite={announcements.polite}
        assertive={announcements.assertive}
      />
      <ToastStack />
      <IrisTooltipHost />

      <ConnectedShellDialogs
        activeSessionId={activeSessionId}
        queries={queries}
        ui={ui}
        chatMutations={chatMutations}
        tagMutations={tagMutations}
        chatActions={chatActions}
        onNavigateSession={onNavigateSession}
        onNewChat={commands.handleNewChat}
        onOpenSettings={commands.handleOpenSettings}
        onOpenShortcuts={commands.handleOpenShortcuts}
        onRunHeartbeat={commands.handleRunHeartbeat}
      />
    </WorkbenchProvider>
  );
}
