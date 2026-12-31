import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { ApprovalsDrawer } from "#src/features/approvals/approvals-drawer.tsx";
import { UsageDialog } from "#src/features/chat/context-manager-dialog.tsx";
import { ShortcutsDialog } from "#src/features/mobile/shortcuts-dialog.tsx";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import {
  DeleteChatDialog,
  RenameChatDialog,
} from "#src/features/shell/chat-manage-dialogs.tsx";
import { CommandPalette } from "#src/features/shell/command-palette.tsx";
import { KvmDialog } from "#src/features/shell/kvm-dialog.tsx";
import type { ShellCommandCallbacks } from "#src/features/shell/palette-items.tsx";
import { SettingsDialog } from "#src/features/shell/settings-dialog.tsx";

export function ShellDialogs({
  activeSessionId,
  sessions,
  kvmOpen,
  kvmRestoreNonce,
  kvmEmbedUrl,
  approvalsOpen,
  targetApprovalId,
  vaultUrl,
  paletteOpen,
  settingsOpen,
  shortcutsOpen,
  renamingSession,
  deletingSession,
  usageOpen,
  renamePending,
  deletePending,
  chatActions,
  onCloseKvm,
  onCloseApprovals,
  onClosePalette,
  onCloseSettings,
  onCloseShortcuts,
  onCloseRename,
  onCloseDelete,
  onCloseUsage,
  onNavigateSession,
  onNewChat,
  onOpenContext,
  onOpenKvm,
  onOpenApprovals,
  onOpenSettings,
  onOpenShortcuts,
  onRunHeartbeat,
  onConfirmRename,
  onConfirmDelete,
}: ShellCommandCallbacks & {
  readonly activeSessionId: string;
  readonly sessions: readonly SessionMeta[];
  readonly kvmOpen: boolean;
  readonly kvmRestoreNonce: number;
  readonly kvmEmbedUrl: string | null;
  readonly approvalsOpen: boolean;
  readonly targetApprovalId: string | null;
  readonly vaultUrl: string | null;
  readonly paletteOpen: boolean;
  readonly settingsOpen: boolean;
  readonly shortcutsOpen: boolean;
  readonly renamingSession: SessionMeta | null;
  readonly deletingSession: SessionMeta | null;
  readonly usageOpen: boolean;
  readonly renamePending: boolean;
  readonly deletePending: boolean;
  readonly chatActions: ChatActionHandlers;
  readonly onCloseKvm: () => void;
  readonly onCloseApprovals: () => void;
  readonly onClosePalette: () => void;
  readonly onCloseSettings: () => void;
  readonly onCloseShortcuts: () => void;
  readonly onCloseRename: () => void;
  readonly onCloseDelete: () => void;
  readonly onCloseUsage: () => void;
  readonly onConfirmRename: (sessionId: string, title: string) => void;
  readonly onConfirmDelete: (sessionId: string) => void;
}) {
  return (
    <>
      <KvmDialog
        open={kvmOpen}
        restoreNonce={kvmRestoreNonce}
        kvmEmbedUrl={kvmEmbedUrl}
        onClose={onCloseKvm}
      />
      <ApprovalsDrawer
        key={targetApprovalId ?? "approvals"}
        open={approvalsOpen}
        targetApprovalId={targetApprovalId}
        vaultUrl={vaultUrl}
        sessions={sessions}
        onNavigateSession={onNavigateSession}
        onClose={onCloseApprovals}
      />
      <CommandPalette
        open={paletteOpen}
        activeSessionId={activeSessionId}
        sessions={sessions}
        hasKvm={kvmEmbedUrl !== null}
        vaultUrl={vaultUrl}
        onClose={onClosePalette}
        onNavigateSession={onNavigateSession}
        onNewChat={onNewChat}
        onOpenContext={onOpenContext}
        onOpenKvm={onOpenKvm}
        onOpenApprovals={onOpenApprovals}
        onOpenSettings={onOpenSettings}
        onOpenShortcuts={onOpenShortcuts}
        onRunHeartbeat={onRunHeartbeat}
        {...chatActions}
      />
      <SettingsDialog open={settingsOpen} onClose={onCloseSettings} />
      <ShortcutsDialog open={shortcutsOpen} onClose={onCloseShortcuts} />
      <RenameChatDialog
        session={renamingSession}
        pending={renamePending}
        onConfirm={onConfirmRename}
        onClose={onCloseRename}
      />
      <DeleteChatDialog
        session={deletingSession}
        pending={deletePending}
        onConfirm={onConfirmDelete}
        onClose={onCloseDelete}
      />
      <UsageDialog
        open={usageOpen}
        sessionId={activeSessionId}
        onClose={onCloseUsage}
      />
    </>
  );
}
