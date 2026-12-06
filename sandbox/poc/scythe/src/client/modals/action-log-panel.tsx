import { useId, useLayoutEffect, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDismissPanel } from "./use-dismiss-panel.ts";
import { Loaded, LoadingBlock } from "#client/app/loaded.tsx";
import { focusBoardHexes } from "#client/app/board-interaction.ts";
import { trpc } from "#client/app/trpc.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import type { LedgerEventSummary } from "#shared/contract.ts";
import "#client/styles/tabletop-cards.css";

type Props = {
  open: boolean;
  gameId: string;
  liveSeq: number;
  onClose: () => void;
};

function showStop(event: LedgerEventSummary | undefined): void {
  uiStore.trigger.setReplaySeq({ seq: event?.seq ?? 0 });
  focusBoardHexes(event?.hexIds ?? []);
}

function groupTurns(events: readonly LedgerEventSummary[]) {
  const groups = new Map<number, LedgerEventSummary[]>();
  for (const ev of events) {
    const group = groups.get(ev.turnStart);
    if (group) group.push(ev);
    else groups.set(ev.turnStart, [ev]);
  }
  return groups;
}

export function ActionLogPanel(props: Props): ReactElement | null {
  const id = useId();
  const panel = useDismissPanel(
    props.open,
    props.onClose,
    ".roster-open, .public-mats-dialog, .turn-recaps",
  );
  const replaySeq = useUiSelector((s) => s.context.replaySeq);
  const targetTurn = useUiSelector((s) => s.context.historyTurnStart);
  const ledger = useQuery({
    ...trpc.games.getLedger.queryOptions({ gameId: props.gameId }),
    enabled: props.open,
  });
  const historicalEvent = ledger.data?.findLast(
    (event) =>
      replaySeq !== null && event.seq <= replaySeq && !event.rolledBack,
  );
  const historyLoaded = ledger.data !== undefined;
  useLayoutEffect(() => {
    if (targetTurn === null) return;
    if (!historyLoaded || !props.open) return;
    const section = panel.current?.querySelector<HTMLElement>(
      `[data-turn-start="${String(targetTurn)}"]`,
    );
    const list = section?.parentElement;
    if (!section || !list) return;
    section.querySelector("h3")?.focus({ preventScroll: true });
    list.scrollTop +=
      section.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }, [props.open, historyLoaded, targetTurn, panel]);
  useLayoutEffect(() => {
    if (!historyLoaded) return;
    if (replaySeq === null || !props.open) return;
    const presentSeq = historicalEvent?.seq ?? 0;
    if (presentSeq !== replaySeq)
      uiStore.trigger.setReplaySeq({ seq: presentSeq });
    focusBoardHexes(historicalEvent?.hexIds ?? []);
  }, [props.open, replaySeq, historicalEvent, historyLoaded]);
  if (!props.open) return null;
  return (
    <aside ref={panel} aria-labelledby={id} className="turn-history">
      <header>
        <h2 id={id}>Turn history</h2>
        <button type="button" className="btn btn-sm" onClick={props.onClose}>
          Close
        </button>
      </header>
      <LoadingBlock
        value={Loaded.fromQuery(ledger)}
        fallback={<p>Loading turns…</p>}
        renderError={(errors) => (
          <p role="alert">{Loaded.messageOf(errors[0].error)}</p>
        )}
      >
        {(events) => {
          const active = events.filter((ev) => !ev.rolledBack);
          const stop =
            replaySeq === null
              ? active.length
              : Math.max(0, active.findIndex((ev) => ev.seq === replaySeq) + 1);
          const groups = groupTurns(events);
          const current = active[stop - 1];
          const label =
            replaySeq === null
              ? "Live"
              : current
                ? current.actor + " " + current.summary
                : "Game setup";
          return (
            <>
              <label>
                Timeline · {label}
                <input
                  type="range"
                  aria-label="Replay timeline"
                  aria-valuetext={label}
                  min={0}
                  max={active.length}
                  value={stop}
                  onChange={(e) => {
                    showStop(active[e.target.valueAsNumber - 1]);
                  }}
                />
              </label>
              {replaySeq === null ? null : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    uiStore.trigger.setReplaySeq({ seq: null });
                    focusBoardHexes([]);
                  }}
                >
                  Return to live
                </button>
              )}
              <div className="history-turns">
                {events.length === 0 ? (
                  <p>The opening turn is underway.</p>
                ) : null}
                {[...groups.entries()].reverse().map(([start, group]) => (
                  <section key={start} data-turn-start={start}>
                    <h3 tabIndex={-1}>
                      Turn {group[0]?.turnNumber} · {group[0]?.turnOwner}
                    </h3>
                    <ol>
                      {group.map((ev) => (
                        <li key={ev.seq}>
                          <button
                            type="button"
                            disabled={ev.rolledBack}
                            aria-current={
                              ev.seq === replaySeq ? "step" : undefined
                            }
                            onClick={() => {
                              showStop(ev);
                            }}
                          >
                            {ev.actor} {ev.summary}
                            {ev.rolledBack ? " · Undone" : ""}
                          </button>
                        </li>
                      ))}
                    </ol>
                  </section>
                ))}
              </div>
            </>
          );
        }}
      </LoadingBlock>
    </aside>
  );
}
