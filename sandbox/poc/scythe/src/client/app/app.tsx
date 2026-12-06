import { useLayoutEffect, useState, type ReactElement } from "react";
import { Loaded, LoadingBlock } from "#client/app/loaded.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { queryClient, trpc } from "#client/app/trpc.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import { useAiDriver } from "#client/app/use-ai-driver.tsx";
import { useGameSync } from "#client/app/use-game-sync.ts";
import { LobbyWaitingRoom } from "#client/lobby/lobby-waiting-room.tsx";
import { hotseatDecisionOwner } from "#client/mat/turn-status.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import {
  ActiveGameView,
  type TurnReceipt,
} from "#client/app/active-game-view.tsx";
import { ActionLogPanel } from "#client/modals/action-log-panel.tsx";
import { InspectionProvider } from "#client/app/inspection.tsx";

function nextHandoff(
  view: ViewerGameState,
  scopedSeat: number | null,
  acceptedSeq: number | null,
) {
  if (!view.config.hotseatMode || acceptedSeq === view.seq) return null;
  const next =
    hotseatDecisionOwner(view) ??
    (scopedSeat === null
      ? view.players.find((p) => p.aiDifficulty === null)?.seatIndex
      : null);
  const player =
    next == null || scopedSeat === next ? undefined : view.players[next];
  return player === undefined
    ? null
    : { seatIndex: player.seatIndex, name: player.displayName };
}

export function GameViewPage({
  gameId,
}: {
  readonly gameId: string;
}): ReactElement | null {
  const scope = useUiSelector((s) => s.context.gameId);
  useLayoutEffect(() => {
    uiStore.trigger.openGame({ gameId });
    return () => {
      uiStore.trigger.openGame({ gameId: null });
    };
  }, [gameId]);
  return scope === gameId ? <GameSession key={gameId} gameId={gameId} /> : null;
}

function GameSession({ gameId }: { readonly gameId: string }): ReactElement {
  const sync = useGameSync(gameId);
  const replaySeq = useUiSelector((s) => s.context.replaySeq);
  const [actionError, setActionError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<TurnReceipt | null>(null);
  const [handoff, setHandoff] = useState<{
    seatIndex: number;
    name: string;
  } | null>(null);
  const [acceptedSeq, setAcceptedSeq] = useState<number | null>(null);
  const scopedSeat = useUiSelector((s) => s.context.hotseatSeatIndex);
  const viewInput = { gameId, perspective: scopedSeat };
  const viewQuery = useQuery(trpc.games.getView.queryOptions(viewInput));
  useLayoutEffect(() => {
    if (receipt === null) return;
    const timer = globalThis.setTimeout(() => {
      setReceipt(null);
    }, 2200);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [receipt]);
  const loadedView = Loaded.fromQuery(viewQuery);
  const replayInput = {
    ...viewInput,
    targetSeq: replaySeq ?? 0,
    version: viewQuery.data?.summary.version,
  };
  const replayQuery = useQuery({
    ...trpc.games.getReplayState.queryOptions(replayInput),
    enabled: replaySeq !== null,
  });

  const invalidateGame = () =>
    Promise.all([
      queryClient.invalidateQueries(trpc.games.getView.queryFilter({ gameId })),
      queryClient.invalidateQueries(
        trpc.games.getLedger.queryFilter({ gameId }),
      ),
    ]);

  const submitMutation = useMutation(
    trpc.games.submitCommand.mutationOptions({
      onSuccess: (result, variables) => {
        setReceipt({
          seq: result.view.seq,
          seat: variables.command.seatIndex,
          deltas: result.deltas,
        });
        setActionError(null);
        if (
          variables.command.type === "TOP_MOVE" ||
          variables.command.type === "BOTTOM_FACTORY_MOVE"
        ) {
          uiStore.trigger.clearMoveDraft();
        }
        return invalidateGame();
      },
      onError: (err) => {
        setActionError(err.message);
      },
    }),
  );

  const undoMutation = useMutation(
    trpc.games.undo.mutationOptions({
      onSuccess: () => {
        setActionError(null);
        uiStore.trigger.clearMoveDraft();
        return invalidateGame();
      },
      onError: (err) => {
        setActionError(err.message);
      },
    }),
  );

  const liveData = viewQuery.data;
  const aiDriver = useAiDriver({
    gameId,
    version: liveData?.summary.version ?? 0,
    displayState: liveData?.view ?? null,
    isReplayMode: replaySeq !== null,
    isMutating: submitMutation.isPending || undoMutation.isPending,
  });

  const handleSwitchColumn = (
    seatIndex: number,
    nextSection: 0 | 1 | 2 | 3,
    expectedVersion: number,
  ): void => {
    void (async () => {
      try {
        const undone = await undoMutation.mutateAsync({
          gameId,
          expectedVersion,
          seatIndex,
          mode: "step",
        });
        await submitMutation.mutateAsync({
          gameId,
          expectedVersion: undone.summary.version,
          command: {
            type: "CHOOSE_SECTION",
            seatIndex,
            sectionIndex: nextSection,
          },
        });
      } catch {
        // Mutation onError handlers already surface errors.
      }
    })();
  };

  return (
    <LoadingBlock
      value={loadedView}
      fallback={
        <main className="lobby-shell">
          <p>Loading Scythe campaign...</p>
        </main>
      }
      renderError={(errors) => (
        <main className="lobby-shell">
          <div role="alert" className="error-banner">
            Failed to load game: {Loaded.messageOf(errors[0].error)}
          </div>
          <Link to="/" className="btn">
            Return to Lobby
          </Link>
        </main>
      )}
    >
      {(viewData, meta) => {
        const { summary, view } = viewData;
        if (view === null || summary.status === "LOBBY") {
          return <LobbyWaitingRoom summary={summary} />;
        }
        const incoming =
          handoff ??
          (replaySeq === null
            ? nextHandoff(view, scopedSeat, acceptedSeq)
            : null);
        if (incoming !== null)
          return (
            <main className="seat-handoff">
              <h1>Pass to {incoming.name}</h1>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  uiStore.trigger.setHotseatSeat({
                    seatIndex: incoming.seatIndex,
                  });
                  setAcceptedSeq(view.seq);
                  setReceipt(null);
                  uiStore.trigger.clearMoveDraft();
                  uiStore.trigger.setDrawer({ drawer: "none" });
                  setHandoff(null);
                }}
              >
                Show my board
              </button>
            </main>
          );
        const isReplayMode = replaySeq !== null;
        if (isReplayMode && replayQuery.data === undefined)
          return (
            <main className="game-shell">
              <p role="status">
                {replayQuery.error?.message ?? "Loading this moment…"}
              </p>
              <ActionLogPanel
                open
                gameId={gameId}
                liveSeq={view.seq}
                onClose={() => {
                  uiStore.trigger.setDrawer({ drawer: "none" });
                }}
              />
            </main>
          );
        return (
          <InspectionProvider
            key={`${gameId}/${String(scopedSeat ?? view.viewerSeat)}/${String(replaySeq ?? "live")}`}
          >
            <ActiveGameView
              gameId={gameId}
              receipt={receipt}
              liveView={view}
              displayState={
                isReplayMode && replayQuery.data !== undefined
                  ? replayQuery.data.view
                  : view
              }
              isReplayMode={isReplayMode}
              syncStatus={sync.status}
              staleCount={meta.errors.length}
              actionError={actionError}
              aiDriver={aiDriver}
              onClearError={() => {
                setActionError(null);
              }}
              onSwitchHotseatSeat={(seatIndex) => {
                if (seatIndex === null) return;
                setReceipt(null);
                uiStore.trigger.clearMoveDraft();
                uiStore.trigger.setDrawer({ drawer: "none" });
                uiStore.trigger.setReplaySeq({ seq: null });
                const next = view.players[seatIndex];
                if (next) setHandoff({ seatIndex, name: next.displayName });
              }}
              onDispatch={(command) => {
                submitMutation.mutate({
                  gameId,
                  expectedVersion: summary.version,
                  command,
                });
              }}
              onUndo={(seatIndex, mode) => {
                undoMutation.mutate({
                  gameId,
                  expectedVersion: summary.version,
                  seatIndex,
                  mode,
                });
              }}
              onSwitchColumn={(seatIndex, nextSection) => {
                handleSwitchColumn(seatIndex, nextSection, summary.version);
              }}
              isMutating={submitMutation.isPending || undoMutation.isPending}
            />
          </InspectionProvider>
        );
      }}
    </LoadingBlock>
  );
}
