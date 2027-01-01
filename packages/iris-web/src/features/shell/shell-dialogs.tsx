import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import { ApprovalsDrawer } from "#src/features/approvals/approvals-drawer.tsx";
import { UsageDialog } from "#src/features/chat/context-manager-dialog.tsx";
import { ShortcutsDialog } from "#src/features/mobile/shortcuts-dialog.tsx";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import {
  DeleteChatDialog,
  RenameChatDialog,
} from "#src/features/shell/chat-manage-dialogs.tsx";
import { CommandPalette } from "#src/features/shell/palette/command-palette.tsx";
import { KvmDialog } from "#src/features/shell/kvm-dialog.tsx";
import type { ShellCommandCallbacks } from "#src/features/shell/palette/palette-items.tsx";
import { SettingsDialog } from "#src/features/shell/settings-dialog.tsx";
import {
  ChatTagsDialog,
  ManageTagsDialog,
} from "#src/features/shell/tags/tags-dialog.tsx";

export function ShellDialogs({
  activeSessionId,
  sessions,
  tags,
  kvmOpen,
  kvmRestoreNonce,
  kvmEmbedUrl,
  approvalsOpen,
  targetApprovalId,
  vaultUrl,
  paletteOpen,
  settingsOpen,
  shortcutsOpen,
  manageTagsOpen,
  taggingSession,
  renamingSession,
  deletingSession,
  usageOpen,
  usageExpandGlobal,
  renamePending,
  deletePending,
  tagPending,
  chatActions,
  onCloseKvm,
  onCloseApprovals,
  onClosePalette,
  onCloseSettings,
  onCloseShortcuts,
  onCloseManageTags,
  onCloseChatTags,
  onCloseRename,
  onCloseDelete,
  onCloseUsage,
  onNavigateSession,
  onNewChat,
  onOpenContext,
  onOpenKvm,
  onOpenApprovals,
  onOpenManageTags,
  onOpenSettings,
  onOpenShortcuts,
  onRunHeartbeat,
  onConfirmRename,
  onConfirmDelete,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  onSetSessionTags,
  onCreateAndApplyTag,
}: ShellCommandCallbacks & {
  readonly activeSessionId: string;
  readonly sessions: readonly SessionMeta[];
  readonly tags: readonly Tag[];
  readonly kvmOpen: boolean;
  readonly kvmRestoreNonce: number;
  readonly kvmEmbedUrl: string | null;
  readonly approvalsOpen: boolean;
  readonly targetApprovalId: string | null;
  readonly vaultUrl: string | null;
  readonly paletteOpen: boolean;
  readonly settingsOpen: boolean;
  readonly shortcutsOpen: boolean;
  readonly manageTagsOpen: boolean;
  readonly taggingSession: SessionMeta | null;
  readonly renamingSession: SessionMeta | null;
  readonly deletingSession: SessionMeta | null;
  readonly usageOpen: boolean;
  readonly usageExpandGlobal: boolean;
  readonly renamePending: boolean;
  readonly deletePending: boolean;
  readonly tagPending: boolean;
  readonly chatActions: ChatActionHandlers;
  readonly onCloseKvm: () => void;
  readonly onCloseApprovals: () => void;
  readonly onClosePalette: () => void;
  readonly onCloseSettings: () => void;
  readonly onCloseShortcuts: () => void;
  readonly onCloseManageTags: () => void;
  readonly onCloseChatTags: () => void;
  readonly onCloseRename: () => void;
  readonly onCloseDelete: () => void;
  readonly onCloseUsage: () => void;
  readonly onConfirmRename: (sessionId: string, title: string) => void;
  readonly onConfirmDelete: (sessionId: string) => void;
  readonly onCreateTag: (input: {
    readonly name: string;
    readonly color: string;
  }) => void;
  readonly onUpdateTag: (input: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  }) => void;
  readonly onDeleteTag: (id: string) => void;
  readonly onSetSessionTags: (
    sessionId: string,
    tagIds: readonly string[],
  ) => void;
  readonly onCreateAndApplyTag: (
    sessionId: string,
    input: { readonly name: string; readonly color: string },
  ) => void;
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
        tags={tags}
        hasKvm={kvmEmbedUrl !== null}
        vaultUrl={vaultUrl}
        onClose={onClosePalette}
        onNavigateSession={onNavigateSession}
        onNewChat={onNewChat}
        onOpenContext={onOpenContext}
        onOpenKvm={onOpenKvm}
        onOpenApprovals={onOpenApprovals}
        onOpenManageTags={onOpenManageTags}
        onOpenSettings={onOpenSettings}
        onOpenShortcuts={onOpenShortcuts}
        onRunHeartbeat={onRunHeartbeat}
        {...chatActions}
      />
      <ManageTagsDialog
        open={manageTagsOpen}
        tags={tags}
        pending={tagPending}
        onCreateTag={onCreateTag}
        onUpdateTag={onUpdateTag}
        onDeleteTag={onDeleteTag}
        onClose={onCloseManageTags}
      />
      <ChatTagsDialog
        session={taggingSession}
        tags={tags}
        pending={tagPending}
        onSetSessionTags={onSetSessionTags}
        onCreateAndApplyTag={onCreateAndApplyTag}
        onOpenManageTags={onOpenManageTags}
        onClose={onCloseChatTags}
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
        defaultExpandGlobal={usageExpandGlobal}
        onClose={onCloseUsage}
      />
    </>
  );
}
