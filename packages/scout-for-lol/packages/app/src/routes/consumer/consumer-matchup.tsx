import { getChampionById } from "@scout-for-lol/data";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { MatchupTipsSection } from "#src/components/matchup/matchup-tips-panel.tsx";
import {
  MatchupGone,
  MatchupLoading,
  MatchupUnavailable,
} from "#src/components/matchup/matchup-shell.tsx";
import {
  MatchupRecords,
  MatchupView,
} from "#src/components/matchup/matchup-view.tsx";
import { track } from "#src/lib/analytics.ts";
import { publicHero } from "#src/lib/matchup/public-matchup.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useConsumerMatchupParams } from "#src/lib/routes/route-params.ts";

/** One champion against another in a lane: how you and your friends have done. */
export function ConsumerMatchup() {
  const { championId, opponentChampionId, lane } = useConsumerMatchupParams();
  const champion = getChampionById(championId);
  const opponent = getChampionById(opponentChampionId);
  const trpc = useTRPC();
  const matchup = useQuery(
    trpc.consumerChampion.matchup.queryOptions(
      { championId, opponentChampionId, lane },
      { enabled: champion !== undefined && opponent !== undefined },
    ),
  );
  // The public win rate only adds to the hero, and only when the meta holds
  // the pair, so a failed read is not worth a wait. It is read apart from the
  // records so neither waits on the other.
  const publicMatchup = useQuery(
    trpc.consumerChampion.publicMatchup.queryOptions(
      { championId, opponentChampionId, lane },
      {
        enabled: champion !== undefined && opponent !== undefined,
        retry: false,
      },
    ),
  );
  const [nowMs] = useState(() => Date.now());
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || (!matchup.isSuccess && !matchup.isError)) return;
    opened.current = true;
    track("matchup_page_opened", {
      outcome: matchup.isSuccess ? "succeeded" : "failed",
    });
  }, [matchup.isError, matchup.isSuccess]);

  // Scope is re-resolved on every read: `strict` drops the retained records
  // when a refresh fails, so they never outlive the access behind them.
  const loaded = Loaded.strict(Loaded.fromQuery(matchup, ["matchup"]));
  if (champion === undefined || opponent === undefined) return <MatchupGone />;
  const records =
    loaded.status === "loading" ? (
      <MatchupLoading />
    ) : loaded.status === "error" ? (
      <MatchupUnavailable onRetry={() => void matchup.refetch()} />
    ) : (
      <MatchupRecords
        matchup={loaded.data}
        championId={championId}
        nowMs={nowMs}
      />
    );
  return (
    <MatchupView
      champion={{ championId, name: champion.name }}
      opponent={{ championId: opponentChampionId, name: opponent.name }}
      lane={lane}
      hero={publicHero(
        publicMatchup.data,
        { champion: champion.name, opponent: opponent.name },
        lane,
      )}
      records={records}
      tips={
        <MatchupTipsSection
          champion={{ key: champion.key, name: champion.name }}
          opponent={{ key: opponent.key, name: opponent.name }}
          lane={lane}
        />
      }
    />
  );
}
