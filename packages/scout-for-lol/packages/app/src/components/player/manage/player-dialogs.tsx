import { AddAccountDialog } from "#src/components/dialogs/add-account-dialog.tsx";
import { EditAccountDialog } from "#src/components/dialogs/edit-account-dialog.tsx";
import { LinkDiscordDialog } from "#src/components/dialogs/link-discord-dialog.tsx";
import { MergePlayersDialog } from "#src/components/dialogs/merge-players-dialog.tsx";
import { RenamePlayerDialog } from "#src/components/dialogs/rename-player-dialog.tsx";
import { TransferAccountDialog } from "#src/components/dialogs/transfer-account-dialog.tsx";
import type { PlayerManageProps } from "#src/components/player/manage/player-types.ts";

/** The forms behind the player page's buttons. */
export function PlayerDialogs(props: PlayerManageProps) {
  const { guildId, alias, perms, dialog } = props;
  const close = () => {
    props.setDialog(undefined);
  };
  const openChange = (open: boolean) => {
    if (!open) close();
  };
  const saved = () => {
    close();
    props.refresh();
  };
  const moved = (nextAlias: string) => {
    close();
    props.onIdentityChange(nextAlias);
  };
  return (
    <>
      {perms.can("players", "update") ? (
        <RenamePlayerDialog
          guildId={guildId}
          currentAlias={alias}
          open={dialog?.kind === "rename"}
          onOpenChange={openChange}
          onRenamed={moved}
        />
      ) : null}
      {perms.can("players", "merge") ? (
        <MergePlayersDialog
          guildId={guildId}
          sourceAlias={alias}
          open={dialog?.kind === "merge"}
          onOpenChange={openChange}
          onMerged={moved}
        />
      ) : null}
      {perms.can("accounts", "transfer") && dialog?.kind === "transfer" ? (
        <TransferAccountDialog
          guildId={guildId}
          account={dialog.account}
          open
          onOpenChange={openChange}
          onTransferred={moved}
        />
      ) : null}
      {perms.can("players", "link") ? (
        <LinkDiscordDialog
          guildId={guildId}
          playerAlias={alias}
          open={dialog?.kind === "link"}
          onOpenChange={openChange}
          onLinked={saved}
        />
      ) : null}
      {perms.can("accounts", "create") ? (
        <AddAccountDialog
          guildId={guildId}
          playerAlias={alias}
          open={dialog?.kind === "add-account"}
          onOpenChange={openChange}
          onAdded={saved}
        />
      ) : null}
      {perms.can("accounts", "update") && dialog?.kind === "edit-account" ? (
        <EditAccountDialog
          guildId={guildId}
          account={dialog.account}
          open
          onOpenChange={openChange}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}
