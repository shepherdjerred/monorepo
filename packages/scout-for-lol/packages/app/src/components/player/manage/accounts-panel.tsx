import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { User } from "lucide-react";
import { useState } from "react";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import {
  riotIdOf,
  type PlayerAccount,
} from "#src/components/player/manage/player-types.ts";
import { relativeWhenInline } from "#src/lib/format/relative-time.ts";
import { regionName } from "#src/lib/regions.ts";

function lastPlayed(account: PlayerAccount, nowMs: number): string {
  const at = account.lastMatchTime;
  const played =
    at === null
      ? "No games yet"
      : `Last played ${relativeWhenInline(new Date(at).getTime(), nowMs)}`;
  return `${played}. ${regionName(account.region)}.`;
}

function AccountMenu(props: {
  account: PlayerAccount;
  onEdit: ((account: PlayerAccount) => void) | undefined;
  onDelete: ((account: PlayerAccount) => void) | undefined;
  deletePending: boolean;
}) {
  const { account, onEdit, onDelete } = props;
  if (onEdit === undefined && onDelete === undefined) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Edit ${riotIdOf(account) ?? account.alias}`}
          className={chipVariants({ variant: "ghost" })}
        >
          Edit
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onEdit === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onEdit(account);
            }}
          >
            Edit account
          </DropdownMenuItem>
        )}
        {onDelete === undefined ? null : (
          <DropdownMenuItem
            // Deleting names the account by Riot ID, so it waits for one.
            disabled={account.riotGameName === null || props.deletePending}
            className="text-scout-danger focus:text-scout-danger"
            onSelect={() => {
              onDelete(account);
            }}
          >
            Delete account
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AccountsPanel(props: {
  accounts: readonly PlayerAccount[];
  onAdd: (() => void) | undefined;
  onEdit: ((account: PlayerAccount) => void) | undefined;
  onDelete: ((account: PlayerAccount) => void) | undefined;
  deletePending: boolean;
}) {
  const [nowMs] = useState(() => Date.now());
  return (
    <ManageSection
      title="Riot accounts"
      action={
        props.onAdd === undefined ? undefined : (
          <button
            type="button"
            aria-haspopup="dialog"
            className={chipVariants({ variant: "ghost" })}
            onClick={props.onAdd}
          >
            Add an account
          </button>
        )
      }
    >
      {props.accounts.length === 0 ? (
        <NothingYet>No accounts.</NothingYet>
      ) : (
        <RowList aria-label="Riot accounts">
          {props.accounts.map((account) => (
            <SentenceRow
              key={account.id}
              className="max-sm:gap-3 max-sm:px-0"
              leading={
                <RowIcon>
                  <User size={20} />
                </RowIcon>
              }
              sentence={
                <b className="[overflow-wrap:anywhere]">
                  {riotIdOf(account) ?? "Looking up Riot ID"}
                </b>
              }
              detail={lastPlayed(account, nowMs)}
              trailing={
                <AccountMenu
                  account={account}
                  onEdit={props.onEdit}
                  onDelete={props.onDelete}
                  deletePending={props.deletePending}
                />
              }
            />
          ))}
        </RowList>
      )}
    </ManageSection>
  );
}
