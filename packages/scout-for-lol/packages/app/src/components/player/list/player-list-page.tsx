import type { DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Input } from "@scout-for-lol/design-system/components/forms/field";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useHref, useNavigate } from "react-router";
import {
  FriendlyPage,
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { NothingYet } from "#src/components/manage-server/manage-section.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useViewerDiscordId } from "#src/hooks/servers/use-viewer-discord-id.ts";
import { matchingPlayers, playerRowLine } from "#src/lib/player/player-row.ts";
import { everyPlayerOptions } from "#src/lib/query/every-player.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC, useTRPCClient } from "#src/lib/query/trpc.ts";
import { plural } from "#src/lib/server/manage.ts";

function usePlayerList(guildId: DiscordGuildId) {
  const trpc = useTRPC();
  const players = useQuery({
    ...everyPlayerOptions({
      client: useTRPCClient(),
      pathKey: trpc.player.listPlayers.pathKey(),
      guildId,
    }),
    staleTime: STALE_TIME_SLOW_LIST,
  });
  const linked = useQuery(
    trpc.player.getCurrentLinkedPlayer.queryOptions({ guildId }),
  );
  const channels = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const guilds = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  return {
    players,
    linked,
    channels,
    serverName:
      guilds.data?.find((guild) => guild.id === guildId)?.name ?? "Server",
  };
}

/** Everyone a server follows, each leading to their own page. */
export function PlayerListPage({ guildId }: { guildId: DiscordGuildId }) {
  const serverPath = `/g/${guildId}`;
  const serverHref = useHref(serverPath);
  const navigate = useNavigate();
  const { perms } = usePermissions(guildId);
  const viewerId = useViewerDiscordId();
  const [search, setSearch] = useState("");
  const data = usePlayerList(guildId);
  const back = {
    label: data.serverName,
    href: serverHref,
    onClick: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      void navigate(serverPath);
    },
  };

  const players = data.players.data;
  if (players === undefined) {
    return data.players.isError ? (
      <FriendlyPageUnavailable
        id="players-unavailable"
        title="Unable to load players"
        lead={data.players.error.message}
        onRetry={() => void data.players.refetch()}
        also={
          <Link to={serverPath} className={chipVariants({ variant: "ghost" })}>
            {data.serverName}
          </Link>
        }
      />
    ) : (
      <FriendlyPageLoading />
    );
  }
  if (data.channels.isPending) return <FriendlyPageLoading />;

  const loaded = Loaded.fromQuery(data.players);
  const linked = Loaded.fromQuery(data.linked);
  const found = matchingPlayers(players, search);
  const pathTo = (alias: string) =>
    `${serverPath}/players/${encodeURIComponent(alias)}`;
  const actions = (
    <>
      {data.linked.data === null || data.linked.data === undefined ? null : (
        <Link
          to={pathTo(data.linked.data.alias)}
          className={chipVariants({ variant: "ghost" })}
        >
          My player
        </Link>
      )}
      {perms.can("subscriptions", "create") ? (
        <Link
          to={`${serverPath}/add-player`}
          className={chipVariants({ variant: "go" })}
        >
          Add a player
        </Link>
      ) : null}
    </>
  );
  return (
    <FriendlyPage>
      <div className="mx-auto grid w-full max-w-[720px] min-w-0 gap-7">
        <PageTitle
          title={
            players.length === 0 ? "Players" : plural(players.length, "player")
          }
          back={back}
          actions={actions}
        />
        {loaded.status === "degraded" ? (
          <StaleState errors={loaded.errors} />
        ) : null}
        {linked.status === "error" ? (
          <p role="alert" className="m-0 text-scout-danger">
            Failed to load linked player:{" "}
            {Loaded.messageOf(linked.errors[0].error)}
          </p>
        ) : null}
        <Panel className="grid min-w-0 gap-4">
          {players.length === 0 ? (
            <NothingYet>No players yet.</NothingYet>
          ) : (
            <div className="scout-friendly">
              <Input
                name="search"
                type="search"
                aria-label="Search players"
                placeholder="Search by name"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </div>
          )}
          {players.length > 0 && found.length === 0 ? (
            <NothingYet>No player matches “{search.trim()}”.</NothingYet>
          ) : null}
          {found.length === 0 ? null : (
            <RowList aria-label="Players">
              {found.map((player) => {
                const line = playerRowLine(player, {
                  canReadAccounts: perms.can("accounts", "read"),
                  canReadSubscriptions: perms.can("subscriptions", "read"),
                  channels: data.channels.data,
                });
                return (
                  <SentenceRow
                    key={player.id}
                    className="max-sm:gap-3"
                    you={
                      viewerId !== undefined && player.discordId === viewerId
                    }
                    leading={
                      <PersonInitial
                        name={player.alias}
                        you={
                          viewerId !== undefined &&
                          player.discordId === viewerId
                        }
                      />
                    }
                    sentence={
                      <b className="[overflow-wrap:anywhere]">{player.alias}</b>
                    }
                    {...(line === undefined ? {} : { detail: line })}
                    trailing={
                      // No hover prefetch: reading a player refreshes their
                      // Riot IDs, so a long list would fan out Riot calls.
                      <Link
                        to={pathTo(player.alias)}
                        aria-label={`Open ${player.alias}`}
                        className={chipVariants({ variant: "ghost" })}
                      >
                        Open
                      </Link>
                    }
                  />
                );
              })}
            </RowList>
          )}
        </Panel>
      </div>
    </FriendlyPage>
  );
}
