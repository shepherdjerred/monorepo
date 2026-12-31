import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { DiscordUser } from "#src/components/discord-user.tsx";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import {
  riotIdOf,
  type ManagedPlayer,
  type PlayerAccount,
} from "#src/components/player/manage/player-types.ts";

export function DiscordSection(props: {
  player: ManagedPlayer;
  canLink: boolean;
  unlinkPending: boolean;
  onLink: () => void;
  onUnlink: () => void;
}) {
  const { discordId, discordUser } = props.player;
  const name = discordUser?.username ?? discordId;
  return (
    <ManageSection title="Discord" variant="open">
      {name === null ? (
        <>
          <NothingYet>Not linked.</NothingYet>
          {props.canLink ? (
            <div>
              <button
                type="button"
                aria-haspopup="dialog"
                className={chipVariants({ variant: "default" })}
                onClick={props.onLink}
              >
                Link Discord
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <RowList aria-label="Discord">
          <SentenceRow
            className="max-sm:gap-3 max-sm:px-0"
            leading={<PersonInitial name={name} />}
            sentence={<b className="[overflow-wrap:anywhere]">@{name}</b>}
            detail="Linked"
            trailing={
              props.canLink ? (
                <button
                  type="button"
                  className={chipVariants({ variant: "ghost" })}
                  disabled={props.unlinkPending}
                  onClick={props.onUnlink}
                >
                  Unlink
                </button>
              ) : undefined
            }
          />
        </RowList>
      )}
    </ManageSection>
  );
}

function MoveAccountFold(props: {
  accounts: readonly PlayerAccount[];
  onMove: (account: PlayerAccount) => void;
}) {
  return (
    <Fold summary="Move an account to someone else">
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {props.accounts.map((account) => (
          <li key={account.id} className="max-w-full">
            <button
              type="button"
              aria-haspopup="dialog"
              className={`${chipVariants({ variant: "default" })} max-w-full`}
              // Moving names the account by Riot ID, so it waits for one.
              disabled={account.riotGameName === null}
              onClick={() => {
                props.onMove(account);
              }}
            >
              <span className="truncate">
                {riotIdOf(account) ?? "Looking up Riot ID"}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Fold>
  );
}

function formatDay(value: Date | string): string {
  return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** The rarer changes, folded away, and the record of who made this player. */
export function PlayerFolds(props: {
  player: ManagedPlayer;
  alias: string;
  onMove: ((account: PlayerAccount) => void) | undefined;
  onMerge: (() => void) | undefined;
  onRemove: (() => void) | undefined;
  removePending: boolean;
}) {
  const { player, alias, onMove, onMerge, onRemove } = props;
  return (
    <div className="grid min-w-0 gap-2">
      {onMove === undefined || player.accounts.length === 0 ? null : (
        <MoveAccountFold accounts={player.accounts} onMove={onMove} />
      )}
      {onMerge === undefined ? null : (
        <Fold summary="Merge with another player">
          <button
            type="button"
            aria-haspopup="dialog"
            className={chipVariants({ variant: "default" })}
            onClick={onMerge}
          >
            Choose a player
          </button>
        </Fold>
      )}
      {onRemove === undefined ? null : (
        <Fold
          summary={<span className="text-scout-danger">Remove {alias}</span>}
        >
          <button
            type="button"
            className={chipVariants({ variant: "default" })}
            disabled={props.removePending}
            onClick={() => {
              if (
                globalThis.confirm(
                  `Delete "${alias}" and all linked accounts/subscriptions?`,
                )
              ) {
                onRemove();
              }
            }}
          >
            Remove player, accounts and channels
          </button>
        </Fold>
      )}
      <Fold summary="Details">
        <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="text-scout-subtle">Added by</dt>
          <dd className="m-0">
            <DiscordUser
              id={player.creatorDiscordId}
              name={player.creatorDiscordUser}
            />
          </dd>
          <dt className="text-scout-subtle">Added</dt>
          <dd className="m-0">{formatDay(player.createdTime)}</dd>
          <dt className="text-scout-subtle">Changed</dt>
          <dd className="m-0">{formatDay(player.updatedTime)}</dd>
          <dt className="text-scout-subtle">Player ID</dt>
          <dd className="m-0">{player.id}</dd>
        </dl>
      </Fold>
    </div>
  );
}
