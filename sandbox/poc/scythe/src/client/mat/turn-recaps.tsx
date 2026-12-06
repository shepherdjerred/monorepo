import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { History } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { trpc } from "#client/app/trpc.ts";
import { uiStore } from "#client/app/ui-store.ts";
import { useGameSync } from "#client/app/use-game-sync.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import { completedTurns } from "#shared/turn-recaps.ts";
import { FACTIONS } from "#engine/data/factions.ts";

function useTurnHistory(
  gameId: string,
  state: ViewerGameState,
  replay: boolean,
) {
  const history = useQuery({
    ...trpc.games.getLedger.queryOptions({ gameId }),
    enabled: false,
  });
  const { refetch } = history;
  const { status } = useGameSync(gameId);
  const { roundNumber, activeSeat, overlapPriorSeat } = state.turn;
  const boundary = [
    roundNumber,
    activeSeat,
    overlapPriorSeat,
    state.phase,
  ].join("/");
  const firstTurn =
    roundNumber === 1 && activeSeat === 0 && state.phase === "playing";
  const last = useRef<{ boundary: string; seq: number; status: string } | null>(
    null,
  );
  useLayoutEffect(() => {
    const previous = last.current;
    last.current = { boundary, seq: state.seq, status };
    if (replay || firstTurn || state.seq === 0) return;
    if (
      previous?.boundary !== boundary ||
      state.seq < previous.seq ||
      (status === "connected" && previous.status === "error")
    ) {
      // The drawer may already be fetching the previous turn when a new one closes.
      const refresh = async () => {
        const { data } = await refetch({ cancelRefetch: false });
        if (
          data &&
          (data.at(-1)?.seq ?? 0) < state.seq &&
          last.current?.boundary === boundary
        )
          await refetch({ cancelRefetch: false });
      };
      void refresh();
    }
  }, [boundary, refetch, replay, state.seq, firstTurn, status]);
  return history.data;
}

export function TurnRecaps({
  gameId,
  state,
  replay,
}: {
  gameId: string;
  state: ViewerGameState;
  replay: boolean;
}) {
  const { getAssetUrl } = useAssets();
  const history = useTurnHistory(gameId, state, replay);
  const turns = completedTurns(history ?? [], state.seq);
  if (turns.length === 0) return null;
  return (
    <ol className="turn-recaps" aria-label="Recent completed turns">
      {turns.map((turn) => {
        const crest = getAssetUrl("factions/" + turn.faction);
        return (
          <li key={turn.start}>
            <button
              type="button"
              aria-label={`Turn ${String(turn.number)}. ${turn.text} Open in History`}
              onClick={() => {
                uiStore.trigger.setDrawer({
                  drawer: "log",
                  turnStart: turn.start,
                });
              }}
            >
              <span
                className="recap-crest"
                style={{ borderColor: FACTIONS[turn.faction].colorHex }}
              >
                {crest === null ? (
                  <History aria-hidden="true" />
                ) : (
                  <img src={crest} alt="" />
                )}
              </span>
              <span className="recap-description">{turn.text}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
