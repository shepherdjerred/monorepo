import { useState, type MouseEvent } from "react";
import { uiStore } from "#client/app/ui-store.ts";
import {
  availableMovers,
  previewMoves,
  type BoardDecision,
} from "#client/board/board-decisions.ts";
import { computeMoveContext } from "#client/board/board-state.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import type { HexDef } from "#engine/types/state.ts";

function returnKeyboardToTile(event: MouseEvent<HTMLButtonElement>) {
  if (event.detail === 0)
    event.currentTarget
      .closest(".territory-anchor")
      ?.querySelector<HTMLButtonElement>(".territory-kbd")
      ?.focus({ preventScroll: true });
}

export function TileContents({
  input,
  hex,
}: {
  readonly input: BoardDecision;
  readonly hex: HexDef;
}) {
  const { state, activeSeat, selectedUnitId, pendingMoveSteps } = input;
  const [packed, setPacked] = useState(false);
  const draft = previewMoves(input);
  const units = Object.values(draft.board.units).filter(
    (u) => u.location === hex.id,
  );
  const resources = Object.values(draft.board.resources).filter(
    (r) => r.hexId === hex.id,
  );
  const selected =
    selectedUnitId === null ? undefined : draft.board.units[selectedUnitId];
  const movers = availableMovers(input, hex.id);
  const full =
    pendingMoveSteps.length >= computeMoveContext(state, activeSeat).maxUnits;

  const cargo = [
    {
      kind: "worker",
      ids:
        selected?.kind === "mech"
          ? units
              .filter((u) => u.kind === "worker" && u.ownerSeat === activeSeat)
              .map((u) => u.id)
          : [],
    },
    ...(["food", "wood", "metal", "oil"] as const).map((kind) => ({
      kind,
      ids: resources.filter((r) => r.type === kind).map((r) => r.id),
    })),
  ].filter((item) => item.ids.length > 0);
  if (selected ? cargo.length === 0 : full || movers.length < 2) return null;
  const setCargo = (kind: string, ids: readonly string[], n: number) => {
    const carrying =
      kind === "worker"
        ? input.pendingCarriedWorkerIds
        : input.pendingCarriedResourceIds;
    const ordered = [
      ...ids.filter((id) => carrying.includes(id)),
      ...ids.filter((id) => !carrying.includes(id)),
    ].slice(0, n);
    if (kind === "worker")
      uiStore.trigger.setPendingCarriedWorkers({ workerIds: ordered });
    else
      uiStore.trigger.setPendingCarriedResources({
        resourceIds: [
          ...input.pendingCarriedResourceIds.filter((id) => !ids.includes(id)),
          ...ordered,
        ],
      });
  };
  if (packed && selected)
    return (
      <button
        type="button"
        className="territory-cargo-collapsed"
        onClick={() => {
          setPacked(false);
        }}
      >
        Adjust cargo
      </button>
    );
  const color = state.players[activeSeat]?.faction;
  return (
    <section
      className="territory-detail"
      style={{ borderTopColor: color ? FACTIONS[color].colorHex : "#c5a45d" }}
    >
      <header>
        <strong>{selected?.kind ?? hex.terrain}</strong>
        <button
          type="button"
          aria-label="Close tile"
          onClick={(event) => {
            returnKeyboardToTile(event);
            uiStore.trigger.selectHex({ hexId: null });
            uiStore.trigger.selectUnit({ unitId: null });
          }}
        >
          ×
        </button>
      </header>
      {!full && movers.length > 1 && (
        <ul className="territory-unit-strip" aria-label="Available units">
          {movers.map((u, i) => (
            <li key={u.id}>
              <button
                type="button"
                aria-pressed={selectedUnitId === u.id}
                onClick={(event) => {
                  returnKeyboardToTile(event);
                  uiStore.trigger.selectUnit({ unitId: u.id });
                }}
              >
                {u.kind} {i + 1}
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && cargo.length > 0 ? (
        <>
          <div className="cargo-legend">
            <b>Load cargo</b>
            <button
              type="button"
              onClick={() => {
                uiStore.trigger.setPendingCarriedWorkers({
                  workerIds: cargo.find((c) => c.kind === "worker")?.ids ?? [],
                });
                uiStore.trigger.setPendingCarriedResources({
                  resourceIds: cargo
                    .filter((c) => c.kind !== "worker")
                    .flatMap((c) => c.ids),
                });
              }}
            >
              Load all
            </button>
          </div>
          <ul className="territory-cargo-list" aria-label="Cargo">
            {cargo.map(({ kind, ids }) => {
              const chosen =
                kind === "worker"
                  ? input.pendingCarriedWorkerIds
                  : input.pendingCarriedResourceIds;
              const count = ids.filter((id) => chosen.includes(id)).length;
              return (
                <li key={kind}>
                  <div className="cargo-count">
                    <span>{kind}</span>
                    <button
                      type="button"
                      aria-label={`Unload one ${kind}`}
                      disabled={count === 0}
                      onClick={() => {
                        setCargo(kind, ids, count - 1);
                      }}
                    >
                      −
                    </button>
                    <output>
                      {count} traveling · {ids.length - count} staying
                    </output>
                    <button
                      type="button"
                      aria-label={`Load one ${kind}`}
                      disabled={count === ids.length}
                      onClick={() => {
                        setCargo(kind, ids, count + 1);
                      }}
                    >
                      +
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {selected && cargo.length > 0 && (
        <button
          type="button"
          onClick={(event) => {
            returnKeyboardToTile(event);
            setPacked(true);
          }}
        >
          Choose destination
        </button>
      )}
    </section>
  );
}
