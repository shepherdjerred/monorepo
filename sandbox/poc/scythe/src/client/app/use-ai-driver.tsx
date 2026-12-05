import { useState, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play, Zap } from "lucide-react";
import { queryClient, trpc, trpcClient } from "#client/app/trpc.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";

export type AiPlaybackSpeed = "normal" | "fast";

function isAiSeat(
  players: readonly ViewerPlayerState[],
  seatIndex: number,
): boolean {
  const player = players[seatIndex];
  return player !== undefined && player.aiDifficulty !== null;
}

function canPlayerUseArtillery(player: ViewerPlayerState | undefined): boolean {
  return (
    player !== undefined &&
    player.unlockedMechAbilities.includes("artillery") &&
    player.power >= 1
  );
}

function findCombatActionableAiSeat(
  players: readonly ViewerPlayerState[],
  combat: NonNullable<ViewerGameState["turn"]["activeCombat"]>,
): number | null {
  if (combat.stage === "pre_combat") {
    if (
      isAiSeat(players, combat.attackerSeat) &&
      canPlayerUseArtillery(players[combat.attackerSeat])
    ) {
      return combat.attackerSeat;
    }
    if (
      isAiSeat(players, combat.defenderSeat) &&
      canPlayerUseArtillery(players[combat.defenderSeat])
    ) {
      return combat.defenderSeat;
    }
    return null;
  }
  if (
    combat.attackerBidStatus === "pending" &&
    isAiSeat(players, combat.attackerSeat)
  ) {
    return combat.attackerSeat;
  }
  return combat.defenderBidStatus === "pending" &&
    isAiSeat(players, combat.defenderSeat)
    ? combat.defenderSeat
    : null;
}

export function findClientActionableAiSeat(
  state: ViewerGameState,
): number | null {
  if (state.phase === "game_over") {
    return null;
  }
  if (state.phase === "auction") {
    const bidder = state.auction?.currentBidderSeat;
    return bidder !== undefined && isAiSeat(state.players, bidder)
      ? bidder
      : null;
  }
  if (state.turn.activeCombat !== null) {
    return findCombatActionableAiSeat(state.players, state.turn.activeCombat);
  }
  if (
    state.turn.overlapPriorSeat !== null &&
    !state.turn.overlapPriorBottomDone &&
    isAiSeat(state.players, state.turn.overlapPriorSeat)
  ) {
    return state.turn.overlapPriorSeat;
  }
  return isAiSeat(state.players, state.turn.activeSeat)
    ? state.turn.activeSeat
    : null;
}

function delayWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type AiDriverState = {
  readonly actionableAiSeat: number | null;
  readonly activeAiPlayer: ViewerPlayerState | null;
  readonly speed: AiPlaybackSpeed;
  readonly paused: boolean;
  readonly isStepping: boolean;
  readonly toggleSpeed: () => void;
  readonly togglePaused: () => void;
};

export function useAiDriver(params: {
  readonly gameId: string;
  readonly version: number;
  readonly displayState: ViewerGameState | null;
  readonly isReplayMode: boolean;
  readonly isMutating: boolean;
}): AiDriverState {
  const { gameId, version, displayState, isReplayMode, isMutating } = params;
  const [speed, setSpeed] = useState<AiPlaybackSpeed>("normal");
  const [paused, setPaused] = useState(false);

  const actionableAiSeat =
    displayState === null || isReplayMode
      ? null
      : findClientActionableAiSeat(displayState);

  const shouldSchedule =
    actionableAiSeat !== null && !isReplayMode && !paused && !isMutating;

  const stepQuery = useQuery({
    queryKey: ["scythe-ai-step", gameId, version, actionableAiSeat, speed],
    enabled: shouldSchedule,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const ready = await delayWithAbort(speed === "fast" ? 140 : 480, signal);
      if (!ready || signal.aborted) {
        throw new Error("AI step cancelled");
      }
      const result = await trpcClient.games.stepAi.mutate({
        gameId,
        expectedVersion: version,
      });
      await Promise.all([
        queryClient.invalidateQueries(
          trpc.games.getView.queryFilter({ gameId }),
        ),
        queryClient.invalidateQueries(
          trpc.games.getLedger.queryFilter({ gameId }),
        ),
      ]);
      return result;
    },
  });

  const activeAiPlayer =
    actionableAiSeat === null || displayState === null
      ? null
      : (displayState.players[actionableAiSeat] ?? null);

  return {
    actionableAiSeat,
    activeAiPlayer,
    speed,
    paused,
    isStepping: stepQuery.isFetching,
    toggleSpeed: () => {
      setSpeed((prev) => (prev === "fast" ? "normal" : "fast"));
    },
    togglePaused: () => {
      setPaused((prev) => !prev);
    },
  };
}

export function AiDriverControls({
  driver,
}: {
  readonly driver: AiDriverState;
}): ReactElement | null {
  if (driver.activeAiPlayer === null) {
    return null;
  }
  const tier =
    driver.activeAiPlayer.aiDifficulty === "medium" ? "Medium" : "Easy";
  return (
    <div className="ai-driver-controls">
      <span className="ai-driver-status">
        {driver.paused
          ? `AI Paused: ${driver.activeAiPlayer.displayName} (${tier})`
          : `AI Acting: ${driver.activeAiPlayer.displayName} (${tier})`}
      </span>
      <div style={{ display: "flex", gap: "0.32rem", flexWrap: "wrap" }}>
        <button
          type="button"
          className={`btn btn-sm ${driver.speed === "fast" ? "btn-primary" : ""}`}
          onClick={driver.toggleSpeed}
          title="Toggle AI playback speed"
        >
          <Zap size={12} />
          {driver.speed === "fast" ? "Fast" : "Normal"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={driver.togglePaused}
          title={driver.paused ? "Resume AI turns" : "Pause AI turns"}
        >
          {driver.paused ? <Play size={12} /> : <Pause size={12} />}
          {driver.paused ? "Resume" : "Pause"}
        </button>
      </div>
    </div>
  );
}
