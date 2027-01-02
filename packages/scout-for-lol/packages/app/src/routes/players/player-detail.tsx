import type { DiscordGuildId } from "@scout-for-lol/data";
import { Loaded } from "@shepherdjerred/loaded";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { PlayerManageView } from "#src/components/player/manage/player-manage-view.tsx";
import {
  riotIdOf,
  type PlayerAccount,
  type PlayerDialog,
} from "#src/components/player/manage/player-types.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { findRegion, type RegionValue } from "#src/lib/regions.ts";
import { nextRiotIdPollInterval } from "#src/lib/riot-id-poll.ts";
import { usePlayerParams } from "#src/lib/routes/route-params.ts";

/** What the account forms need to name an account, or why they cannot. */
function accountTarget(
  account: PlayerAccount,
): { riotId: string; region: RegionValue } | { unknownRegion: string } | null {
  const riotId = riotIdOf(account);
  if (riotId === undefined) return null;
  const region = findRegion(account.region);
  return region === null
    ? { unknownRegion: account.region }
    : { riotId, region };
}

/** The player's writes: unlink, delete an account, delete the player. */
function usePlayerWrites(input: {
  guildId: DiscordGuildId;
  alias: string;
  refresh: () => void;
  setError: (message: string | null) => void;
}) {
  const { guildId, alias, refresh, setError } = input;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const done = () => {
    setError(null);
    refresh();
  };
  const unlink = useMutation(
    trpc.player.unlinkDiscord.mutationOptions({
      meta: analyticsMeta("player_discord_unlinked"),
      onSuccess: done,
      onError: (err) => {
        setError(err.message);
      },
    }),
  );
  const deleteAccount = useMutation(
    trpc.player.deleteAccount.mutationOptions({
      meta: analyticsMeta("player_account_deleted"),
      onSuccess: done,
      onError: (err) => {
        setError(err.message);
      },
    }),
  );
  const deletePlayer = useMutation(
    trpc.player.deletePlayer.mutationOptions({
      meta: analyticsMeta("player_deleted"),
      onSuccess: () => {
        // The players list carries a long staleTime; invalidate it before
        // navigating back so the just-deleted player doesn't linger in it.
        void queryClient.invalidateQueries({
          queryKey: trpc.player.listPlayers.pathKey(),
        });
        void navigate(`/g/${guildId}/players`);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );
  return {
    unlinkPending: unlink.isPending,
    deleteAccountPending: deleteAccount.isPending,
    deletePlayerPending: deletePlayer.isPending,
    unlink: () => {
      if (!globalThis.confirm(`Unlink Discord from "${alias}"?`)) return;
      unlink.mutate({ guildId, playerAlias: alias });
    },
    deleteAccount: (account: PlayerAccount) => {
      const target = accountTarget(account);
      if (target === null) return;
      if ("unknownRegion" in target) {
        setError(`Unknown region "${target.unknownRegion}".`);
        return;
      }
      const question = `Delete account ${target.riotId} from "${alias}"?`;
      if (!globalThis.confirm(question)) return;
      deleteAccount.mutate({ guildId, ...target });
    },
    deletePlayer: () => {
      deletePlayer.mutate({ guildId, alias });
    },
  };
}

export function PlayerDetail() {
  const { guildId, alias } = usePlayerParams();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { perms } = usePermissions(guildId);
  const [dialog, setDialog] = useState<PlayerDialog>();
  const [error, setError] = useState<string | null>(null);

  const playerKey = trpc.player.getPlayer.queryKey({ guildId, alias });
  // Bounded poll for accounts whose Riot ID is still resolving (see helper).
  const unresolvedPollsRef = useRef(0);
  const playerQuery = useQuery(
    trpc.player.getPlayer.queryOptions(
      { guildId, alias },
      {
        // Freshly added accounts start with an unresolved Riot ID (resolved
        // server-side shortly after). Poll (bounded) until every account
        // resolves so the user never has to reload by hand.
        refetchInterval: (query) =>
          nextRiotIdPollInterval(
            query.state.data?.accounts,
            unresolvedPollsRef,
          ),
      },
    ),
  );
  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions({ guildId }),
  );

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: playerKey });
    // Keep the channel-centric surfaces in sync with player-page edits.
    void queryClient.invalidateQueries({
      queryKey: trpc.subscription.list.pathKey(),
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.player.listPlayers.pathKey(),
    });
  }

  const writes = usePlayerWrites({ guildId, alias, refresh, setError });
  const player = Loaded.fromQuery(playerQuery, ["player.getPlayer"]);
  if (player.status === "loading") return <FriendlyPageLoading />;
  if (player.status === "error") {
    return (
      <FriendlyPageUnavailable
        id="player-unavailable"
        title="Unable to load this player"
        lead={Loaded.messageOf(player.errors[0].error)}
        onRetry={() => void playerQuery.refetch()}
      />
    );
  }

  return (
    <PlayerManageView
      guildId={guildId}
      alias={alias}
      player={player.data}
      channels={channelsQuery.data}
      perms={perms}
      writes={writes}
      error={error}
      setError={setError}
      stale={
        <StaleState
          errors={player.status === "degraded" ? player.errors : []}
        />
      }
      dialog={dialog}
      setDialog={setDialog}
      onMoveAccount={(account) => {
        const target = accountTarget(account);
        if (target === null) return;
        if ("unknownRegion" in target) {
          setError(`Unknown region "${target.unknownRegion}".`);
          return;
        }
        setDialog({ kind: "transfer", account: target });
      }}
      refresh={refresh}
      onIdentityChange={(nextAlias) => {
        // Identity-moving changes alter the alias or account ownership in the
        // slow player-list cache. Invalidate it before leaving this route so
        // the next list visit cannot show stale aliases or counts.
        void queryClient.invalidateQueries({
          queryKey: trpc.player.listPlayers.pathKey(),
        });
        void navigate(`/g/${guildId}/players/${encodeURIComponent(nextAlias)}`);
      }}
    />
  );
}
