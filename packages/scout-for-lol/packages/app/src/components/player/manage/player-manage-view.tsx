import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useQuery } from "@tanstack/react-query";
import { Link, useHref, useNavigate } from "react-router";
import { TWO_COLUMNS } from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { AccountsPanel } from "#src/components/player/manage/accounts-panel.tsx";
import { CompetingPanel } from "#src/components/player/manage/competing-panel.tsx";
import { PlayerDialogs } from "#src/components/player/manage/player-dialogs.tsx";
import {
  DiscordSection,
  PlayerFolds,
} from "#src/components/player/manage/player-side.tsx";
import type { PlayerManageProps } from "#src/components/player/manage/player-types.ts";
import { PlayerSubscriptionsManager } from "#src/components/player/player-subscriptions-manager.tsx";
import { useLadderServers } from "#src/hooks/servers/use-ladder-servers.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { plural } from "#src/lib/server/manage.ts";
import { personPath } from "#src/lib/server/server-page.ts";

function PlayerTitle(props: PlayerManageProps) {
  const { guildId, player, perms } = props;
  const serverPath = `/g/${guildId}`;
  const serverHref = useHref(serverPath);
  const navigate = useNavigate();
  const trpc = useTRPC();
  const ladders = useLadderServers();
  const guilds = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const count = player.subscriptions.length;
  const actions = (
    <>
      {ladders.has(guildId) ? (
        <Link
          to={personPath(player.id)}
          className={chipVariants({ variant: "default" })}
        >
          See profile
        </Link>
      ) : null}
      {perms.can("players", "update") ? (
        <button
          type="button"
          aria-haspopup="dialog"
          className={chipVariants({ variant: "ghost" })}
          onClick={() => {
            props.setDialog({ kind: "rename" });
          }}
        >
          Rename
        </button>
      ) : null}
    </>
  );
  return (
    <PageTitle
      title={<span className="[overflow-wrap:anywhere]">{props.alias}</span>}
      facts={
        count === 0
          ? "Not posting anywhere."
          : `Posting in ${plural(count, "channel")}.`
      }
      back={{
        label:
          guilds.data?.find((guild) => guild.id === guildId)?.name ?? "Server",
        href: serverHref,
        onClick: (event) => {
          event.preventDefault();
          void navigate(serverPath);
        },
      }}
      actions={actions}
    />
  );
}

/** One player: their Riot accounts, where they post and what they are in. */
export function PlayerManageView(props: PlayerManageProps) {
  const { guildId, alias, player, perms, writes } = props;
  return (
    <FriendlyPage>
      <PlayerTitle {...props} />
      {props.stale}
      {props.error === null ? null : (
        <p role="alert" className="m-0 text-scout-danger">
          {props.error}
        </p>
      )}
      <div className={TWO_COLUMNS}>
        <div className="grid min-w-0 gap-7">
          <AccountsPanel
            accounts={player.accounts}
            onAdd={
              perms.can("accounts", "create")
                ? () => {
                    props.setDialog({ kind: "add-account" });
                  }
                : undefined
            }
            onEdit={
              perms.can("accounts", "update")
                ? (account) => {
                    props.setDialog({ kind: "edit-account", account });
                  }
                : undefined
            }
            onDelete={
              perms.can("accounts", "delete") ? writes.deleteAccount : undefined
            }
            deletePending={writes.deleteAccountPending}
          />
          <PlayerSubscriptionsManager
            guildId={guildId}
            alias={alias}
            subscriptions={player.subscriptions}
            channels={props.channels}
            perms={perms}
            refresh={props.refresh}
            setActionError={props.setError}
          />
          <CompetingPanel
            guildId={guildId}
            competitions={player.competitions}
          />
        </div>
        <div className="grid min-w-0 gap-4">
          <DiscordSection
            player={player}
            canLink={perms.can("players", "link")}
            unlinkPending={writes.unlinkPending}
            onLink={() => {
              props.setDialog({ kind: "link" });
            }}
            onUnlink={writes.unlink}
          />
          <PlayerFolds
            player={player}
            alias={alias}
            onMove={
              perms.can("accounts", "transfer")
                ? props.onMoveAccount
                : undefined
            }
            onMerge={
              perms.can("players", "merge")
                ? () => {
                    props.setDialog({ kind: "merge" });
                  }
                : undefined
            }
            onRemove={
              perms.can("players", "delete") ? writes.deletePlayer : undefined
            }
            removePending={writes.deletePlayerPending}
          />
        </div>
      </div>
      <PlayerDialogs {...props} />
    </FriendlyPage>
  );
}
