import { Loaded } from "@shepherdjerred/loaded";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { LiveGameView } from "#src/components/live/live-game-view.tsx";
import { LiveMatchup } from "#src/components/live/live-matchup.tsx";
import {
  LiveGameGone,
  LiveLoading,
  LiveUnavailable,
} from "#src/components/live/live-shell.tsx";
import { track } from "#src/lib/analytics.ts";
import {
  friendRecordLine,
  onlyLiveFriend,
} from "#src/lib/live/live-friend-record.ts";
import { LIVE_REFRESH_MS } from "#src/lib/live/live-game.ts";
import { isGameNotFound } from "#src/lib/live/live-errors.ts";
import { refusalLead } from "#src/lib/query/access-refusal.ts";
import { retryRead } from "#src/lib/query/retry-read.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useConsumerLiveGameParams } from "#src/lib/routes/route-params.ts";

/** One game's lobby. It keeps refreshing until the game is over. */
export function ConsumerLiveGame() {
  const { riotMatchId } = useConsumerLiveGameParams();
  const trpc = useTRPC();
  const game = useQuery(
    trpc.consumerLive.game.queryOptions(
      { riotMatchId },
      {
        refetchInterval: (query) =>
          query.state.data?.ended === true ? false : LIVE_REFRESH_MS,
        retry: retryRead(3),
      },
    ),
  );
  // A lone friend's record on their champion only adds to the lobby, so a
  // failed read is not worth a wait; it reuses the champion page's read.
  const friend = onlyLiveFriend(game.data);
  const record = useQuery(
    trpc.consumerChampion.compare.queryOptions(
      friend?.friend == null
        ? skipToken
        : {
            championId: friend.championId,
            games: "all",
            playerId: friend.friend.playerId,
          },
      { retry: false },
    ),
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || (!game.isSuccess && !game.isError)) return;
    opened.current = true;
    track("live_game_opened", {
      outcome: game.isSuccess ? "succeeded" : "failed",
    });
  }, [game.isError, game.isSuccess]);

  // Scope is re-resolved on every read: `strict` drops the retained lobby when
  // a refresh fails, so a lobby never outlives the access behind it.
  const loaded = Loaded.strict(Loaded.fromQuery(game, ["liveGame"]));
  if (loaded.status === "loading") return <LiveLoading />;
  if (loaded.status === "error") {
    return isGameNotFound(game.error) ? (
      <LiveGameGone />
    ) : (
      <LiveUnavailable
        title={refusalLead(game.error, "This game could not be loaded")}
        onRetry={() => void game.refetch()}
      />
    );
  }
  return (
    <LiveGameView
      game={loaded.data}
      now={game.dataUpdatedAt}
      matchup={<LiveMatchup game={loaded.data} />}
      friendRecord={friendRecordLine(record.data?.rows[0])}
    />
  );
}
