import { type ReactElement } from "react";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import {
  computeMoveContext,
  toBoardStateForMovement,
} from "#client/board/board-renderer.ts";
import { BOARD_HEXES, getHexDef } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getHexController,
  getResourcesOnHex,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import {
  type ReachableDestination,
  computeReachableHexes,
} from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  HexDef,
  HexId,
  ResourceEntity,
  UnitEntity,
} from "#engine/types/state.ts";
import { formatHexLabel, formatHexShort } from "#shared/hex-labels.ts";

export type HexInspectorBarProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly isMoveModeActive: boolean;
  readonly canAct: boolean;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly isMutating: boolean;
};

const PILL_BTN = {
  padding: "2px 7px",
  borderRadius: 6,
  border: "1px solid #44403c",
  backgroundColor: "#292524",
  color: "#e7e5e4",
  fontSize: 12,
} as const;

function resolveDefaultHexId(
  state: ViewerGameState,
  actingSeat: number,
): HexId {
  const charUnit = Object.values(state.units).find(
    (u) =>
      u.ownerSeat === actingSeat &&
      u.kind === "character" &&
      u.location !== null,
  );
  if (charUnit?.location !== null && charUnit?.location !== undefined) {
    return charUnit.location;
  }
  const player = state.players[actingSeat];
  return player === undefined
    ? (BOARD_HEXES[0]?.id ?? "hex_4_0")
    : FACTIONS[player.faction].homeBaseHexId;
}

function formatUnitLabel(unit: UnitEntity): string {
  if (unit.kind === "character") return "Character";
  if (unit.kind === "mech") {
    return unit.mechIndex === null
      ? "Mech"
      : `Mech #${String(unit.mechIndex + 1)}`;
  }
  return "Worker";
}

function formatHexOptionLabel(
  boardState: CanonicalGameState,
  hex: HexDef,
): string {
  const units = getUnitsOnHex(boardState, hex.id);
  const struct = getStructureOnHex(boardState, hex.id);
  const parts: string[] = [formatHexLabel(hex.id)];
  if (boardState.encounterTokens.includes(hex.id)) parts.push("encounter");
  if (struct !== null) parts.push(struct.kind);
  if (units.length > 0) parts.push(`${String(units.length)}u`);
  return parts.join(" · ");
}

function formatDestinationTag(dest: ReachableDestination): string {
  if (dest.triggersCombat) return " [Combat]";
  return dest.retreatsEnemyWorkers > 0
    ? ` [Retreats ${String(dest.retreatsEnemyWorkers)} Worker]`
    : "";
}

function computeInspectorMoveData(params: {
  readonly state: ViewerGameState;
  readonly boardState: CanonicalGameState;
  readonly actingSeat: number;
  readonly activeHexId: HexId;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly isMoveModeActive: boolean;
  readonly canAct: boolean;
  readonly isMutating: boolean;
}) {
  const selectedUnit =
    params.selectedUnitId === null
      ? undefined
      : params.state.units[params.selectedUnitId];
  const isOwnUnitSelected =
    selectedUnit?.ownerSeat === params.actingSeat &&
    selectedUnit.location !== null;
  const moveCtx = computeMoveContext(params.state, params.actingSeat);
  const hasCarryCargo =
    params.pendingCarriedWorkerIds.length > 0 ||
    params.pendingCarriedResourceIds.length > 0;
  const reachableDestinations = isOwnUnitSelected
    ? [
        ...computeReachableHexes(
          params.boardState,
          params.actingSeat,
          selectedUnit.id,
          { isFactoryMove: moveCtx.isFactoryMove, hasCarryCargo },
        ).values(),
      ]
    : [];
  const canCarryOnHex =
    params.isMoveModeActive &&
    params.canAct &&
    isOwnUnitSelected &&
    selectedUnit.location === params.activeHexId;
  const maxAllowed = moveCtx.isFactoryMove ? 1 : Math.max(moveCtx.maxUnits, 1);
  const canStageMore =
    params.isMoveModeActive &&
    params.canAct &&
    isOwnUnitSelected &&
    (params.pendingMoveSteps.some((s) => s.unitId === selectedUnit.id) ||
      params.pendingMoveSteps.length < maxAllowed);
  const canCommitMove =
    params.isMoveModeActive &&
    params.canAct &&
    !params.isMutating &&
    params.pendingMoveSteps.length > 0 &&
    (!moveCtx.isFactoryMove || params.pendingMoveSteps.length === 1);
  return {
    selectedUnit,
    isOwnUnitSelected,
    moveCtx,
    reachableDestinations,
    canCarryOnHex,
    canStageMore,
    canCommitMove,
  };
}

function HexSummaryHeader({
  state,
  boardState,
  activeHexId,
}: {
  readonly state: ViewerGameState;
  readonly boardState: CanonicalGameState;
  readonly activeHexId: HexId;
}): ReactElement {
  const hexDef = getHexDef(activeHexId);
  const controllerSeat = getHexController(boardState, activeHexId);
  const controllerPlayer =
    controllerSeat === null ? undefined : state.players[controllerSeat];
  const structure = getStructureOnHex(boardState, activeHexId);
  const structureOwner =
    structure === null ? undefined : state.players[structure.ownerSeat];
  const hasEncounter = state.encounterTokens.includes(activeHexId);

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
      }}
    >
      <label
        htmlFor="scythe-hex-select"
        style={{ fontWeight: 700, color: "#fbbf24" }}
      >
        Hex
      </label>
      <select
        id="scythe-hex-select"
        aria-label="Inspect hex"
        value={activeHexId}
        onChange={(e) => {
          uiStore.send({ type: "selectHex", hexId: e.target.value });
        }}
        style={{
          backgroundColor: "#292524",
          color: "#fafaf9",
          border: "1px solid #44403c",
          borderRadius: 6,
          padding: "4px 8px",
          fontSize: 12,
        }}
      >
        {BOARD_HEXES.map((hex) => (
          <option key={hex.id} value={hex.id}>
            {formatHexOptionLabel(boardState, hex)}
          </option>
        ))}
      </select>
      <span style={{ color: "#d6d3d1" }}>
        Terrain: <strong>{hexDef.terrain}</strong>
        {hexDef.homeFaction === null
          ? ""
          : ` (${FACTIONS[hexDef.homeFaction].name})`}
      </span>
      {hexDef.isTunnel ? (
        <span
          style={{
            padding: "2px 6px",
            borderRadius: 4,
            backgroundColor: "#334155",
            fontSize: 11,
          }}
        >
          Tunnel
        </span>
      ) : null}
      {hasEncounter ? (
        <span
          style={{
            padding: "2px 6px",
            borderRadius: 4,
            backgroundColor: "#14532d",
            color: "#fef08a",
            fontSize: 11,
          }}
        >
          Encounter
        </span>
      ) : null}
      <span style={{ color: "#a8a29e" }}>
        Control:{" "}
        <strong style={{ color: "#f5f5f4" }}>
          {controllerPlayer === undefined
            ? "Uncontrolled"
            : controllerPlayer.displayName}
        </strong>
      </span>
      {structure === null ? null : (
        <span style={{ color: "#e7e5e4" }}>
          Structure:{" "}
          <strong>
            {structure.kind} ({structureOwner?.displayName ?? "Unknown"})
          </strong>
        </span>
      )}
    </div>
  );
}

function HexUnitsList({
  state,
  unitsOnHex,
  actingSeat,
  canAct,
  selectedUnit,
  canCarryOnHex,
  pendingCarriedWorkerIds,
}: {
  readonly state: ViewerGameState;
  readonly unitsOnHex: readonly UnitEntity[];
  readonly actingSeat: number;
  readonly canAct: boolean;
  readonly selectedUnit: UnitEntity | undefined;
  readonly canCarryOnHex: boolean;
  readonly pendingCarriedWorkerIds: readonly string[];
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        alignItems: "center",
      }}
    >
      <span style={{ color: "#a8a29e", fontWeight: 600 }}>Units:</span>
      {unitsOnHex.length === 0 ? (
        <span style={{ color: "#78716c" }}>None</span>
      ) : (
        unitsOnHex.map((unit) => {
          const owner = state.players[unit.ownerSeat];
          const isSelected = unit.id === selectedUnit?.id;
          const isOwn = unit.ownerSeat === actingSeat;
          const isWorkerCarried = pendingCarriedWorkerIds.includes(unit.id);
          const showCarryWorker =
            canCarryOnHex &&
            isOwn &&
            selectedUnit?.kind === "mech" &&
            unit.kind === "worker" &&
            unit.id !== selectedUnit.id;
          return (
            <div
              key={unit.id}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "3px 8px",
                borderRadius: 6,
                backgroundColor: isSelected ? "#0c4a6e" : "#292524",
                border: isSelected ? "1px solid #38bdf8" : "1px solid #44403c",
              }}
            >
              <span>
                {owner?.displayName ?? `Seat ${String(unit.ownerSeat)}`} ·{" "}
                {formatUnitLabel(unit)}
              </span>
              {isOwn && canAct ? (
                <button
                  type="button"
                  onClick={() => {
                    uiStore.send({
                      type: "selectUnit",
                      unitId: isSelected ? null : unit.id,
                    });
                  }}
                  style={{
                    padding: "2px 6px",
                    borderRadius: 4,
                    border: "1px solid #57534e",
                    backgroundColor: isSelected ? "#0284c7" : "#44403c",
                    color: "#fafaf9",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  {isSelected ? "Selected" : "Select Unit"}
                </button>
              ) : null}
              {showCarryWorker ? (
                <button
                  type="button"
                  onClick={() => {
                    uiStore.send({
                      type: "toggleCarryWorker",
                      workerId: unit.id,
                    });
                  }}
                  style={{
                    padding: "2px 6px",
                    borderRadius: 4,
                    border: "1px solid #b45309",
                    backgroundColor: isWorkerCarried ? "#d97706" : "#292524",
                    color: "#fef3c7",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  {isWorkerCarried ? "Carrying Worker" : "Carry Worker"}
                </button>
              ) : null}
            </div>
          );
        })
      )}
    </div>
  );
}

function HexResourcesList({
  resourcesOnHex,
  canCarryOnHex,
  pendingCarriedResourceIds,
}: {
  readonly resourcesOnHex: readonly ResourceEntity[];
  readonly canCarryOnHex: boolean;
  readonly pendingCarriedResourceIds: readonly string[];
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        alignItems: "center",
      }}
    >
      <span style={{ color: "#a8a29e", fontWeight: 600 }}>Resources:</span>
      {resourcesOnHex.length === 0 ? (
        <span style={{ color: "#78716c" }}>None</span>
      ) : (
        resourcesOnHex.map((res) => {
          const carried = pendingCarriedResourceIds.includes(res.id);
          return (
            <button
              key={res.id}
              type="button"
              disabled={!canCarryOnHex}
              onClick={() => {
                uiStore.send({
                  type: "toggleCarryResource",
                  resourceId: res.id,
                });
              }}
              style={{
                ...PILL_BTN,
                border: carried ? "1px solid #fbbf24" : "1px solid #44403c",
                backgroundColor: carried ? "#78350f" : "#292524",
                color: "#fafaf9",
                cursor: canCarryOnHex ? "pointer" : "default",
              }}
            >
              {res.type}
              {carried ? " (Carry)" : ""}
            </button>
          );
        })
      )}
    </div>
  );
}

function ReachableDestinationsBar({
  selectedUnit,
  destinations,
  canStageMore,
  pendingCarriedWorkerIds,
  pendingCarriedResourceIds,
}: {
  readonly selectedUnit: UnitEntity;
  readonly destinations: readonly ReachableDestination[];
  readonly canStageMore: boolean;
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        alignItems: "center",
      }}
    >
      <span style={{ color: "#93c5fd", fontWeight: 600 }}>
        Reachable for {formatUnitLabel(selectedUnit)} (
        {selectedUnit.location === null
          ? ""
          : formatHexShort(selectedUnit.location)}
        ):
      </span>
      {destinations.length === 0 ? (
        <span style={{ color: "#78716c" }}>No reachable hexes</span>
      ) : (
        destinations.map((dest) => {
          const bg = dest.triggersCombat
            ? "#450a0a"
            : dest.retreatsEnemyWorkers > 0
              ? "#451a03"
              : "#052e16";
          const border = dest.triggersCombat
            ? "1px solid #ef4444"
            : dest.retreatsEnemyWorkers > 0
              ? "1px solid #f59e0b"
              : "1px solid #22c55e";
          return (
            <button
              key={dest.hexId}
              type="button"
              onClick={() => {
                uiStore.send(
                  canStageMore
                    ? {
                        type: "addMoveStep",
                        step: {
                          unitId: selectedUnit.id,
                          toHexId: dest.hexId,
                          carriedWorkerIds: pendingCarriedWorkerIds,
                          carriedResourceIds: pendingCarriedResourceIds,
                        },
                      }
                    : { type: "selectHex", hexId: dest.hexId },
                );
              }}
              style={{
                padding: "3px 8px",
                borderRadius: 6,
                fontSize: 12,
                cursor: "pointer",
                backgroundColor: bg,
                color: "#f5f5f4",
                border,
              }}
            >
              {formatHexShort(dest.hexId)} · {String(dest.steps)}
              {formatDestinationTag(dest)}
            </button>
          );
        })
      )}
    </div>
  );
}

function MoveDraftControls({
  state,
  pendingMoveSteps,
  selectedUnitId,
  maxUnits,
  canCommitMove,
  isMutating,
  onExecuteMove,
}: {
  readonly state: ViewerGameState;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly selectedUnitId: string | null;
  readonly maxUnits: number;
  readonly canCommitMove: boolean;
  readonly isMutating: boolean;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
}): ReactElement {
  const canUndoStep = !isMutating && pendingMoveSteps.length > 0;
  const canClear =
    !isMutating && (pendingMoveSteps.length > 0 || selectedUnitId !== null);

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
        alignItems: "center",
        justifyContent: "space-between",
        paddingTop: 6,
        borderTop: "1px solid #292524",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "center",
        }}
      >
        <span style={{ color: "#fbbf24", fontWeight: 600 }}>
          Move Draft ({String(pendingMoveSteps.length)}/{String(maxUnits)}):
        </span>
        {pendingMoveSteps.length === 0 ? (
          <span style={{ color: "#a8a29e" }}>
            Select a unit then pick a destination hex
          </span>
        ) : (
          pendingMoveSteps.map((step) => {
            const u = state.units[step.unitId];
            const label = u === undefined ? step.unitId : formatUnitLabel(u);
            const cargoParts: string[] = [];
            if (step.carriedWorkerIds.length > 0)
              cargoParts.push(`${String(step.carriedWorkerIds.length)}w`);
            if (step.carriedResourceIds.length > 0)
              cargoParts.push(`${String(step.carriedResourceIds.length)}r`);
            const cargo =
              cargoParts.length > 0 ? ` (+${cargoParts.join(",")})` : "";
            return (
              <span
                key={step.unitId}
                style={{
                  padding: "2px 8px",
                  borderRadius: 6,
                  backgroundColor: "#292524",
                  border: "1px solid #57534e",
                  fontSize: 12,
                }}
              >
                {label} → {formatHexShort(step.toHexId)}
                {cargo}
              </span>
            );
          })
        )}
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          disabled={!canUndoStep}
          onClick={() => {
            uiStore.send({ type: "removeLastMoveStep" });
          }}
          style={{
            ...PILL_BTN,
            padding: "4px 10px",
            cursor: canUndoStep ? "pointer" : "not-allowed",
          }}
        >
          Undo Step
        </button>
        <button
          type="button"
          disabled={!canClear}
          onClick={() => {
            uiStore.send({ type: "clearMoveDraft" });
          }}
          style={{
            ...PILL_BTN,
            padding: "4px 10px",
            cursor: canClear ? "pointer" : "not-allowed",
          }}
        >
          Clear Draft
        </button>
        <button
          type="button"
          disabled={!canCommitMove}
          onClick={() => {
            onExecuteMove(pendingMoveSteps);
          }}
          style={{
            padding: "4px 12px",
            borderRadius: 6,
            border: "1px solid #ca8a04",
            backgroundColor: canCommitMove ? "#ca8a04" : "#44403c",
            color: canCommitMove ? "#1c1917" : "#a8a29e",
            fontWeight: 700,
            fontSize: 12,
            cursor: canCommitMove ? "pointer" : "not-allowed",
          }}
        >
          {isMutating ? "Moving..." : "Commit Move"}
        </button>
      </div>
    </div>
  );
}

export function HexInspectorBar({
  state,
  actingSeat,
  isMoveModeActive,
  canAct,
  onExecuteMove,
  isMutating,
}: HexInspectorBarProps): ReactElement {
  const selectedHexId = useUiSelector((s) => s.context.selectedHexId);
  const selectedUnitId = useUiSelector((s) => s.context.selectedUnitId);
  const pendingMoveSteps = useUiSelector((s) => s.context.pendingMoveSteps);
  const pendingCarriedWorkerIds = useUiSelector(
    (s) => s.context.pendingCarriedWorkerIds,
  );
  const pendingCarriedResourceIds = useUiSelector(
    (s) => s.context.pendingCarriedResourceIds,
  );

  const activeHexId = selectedHexId ?? resolveDefaultHexId(state, actingSeat);
  const boardState = toBoardStateForMovement(state);
  const unitsOnHex = getUnitsOnHex(boardState, activeHexId);
  const resourcesOnHex = getResourcesOnHex(boardState, activeHexId);
  const move = computeInspectorMoveData({
    state,
    boardState,
    actingSeat,
    activeHexId,
    selectedUnitId,
    pendingMoveSteps,
    pendingCarriedWorkerIds,
    pendingCarriedResourceIds,
    isMoveModeActive,
    canAct,
    isMutating,
  });

  return (
    <section
      aria-label="Hex inspector and move staging"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: 12,
        borderRadius: 10,
        backgroundColor: "#1c1917",
        border: "1px solid #292524",
        color: "#f5f5f4",
        fontSize: 13,
      }}
    >
      <HexSummaryHeader
        state={state}
        boardState={boardState}
        activeHexId={activeHexId}
      />
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          alignItems: "flex-start",
        }}
      >
        <HexUnitsList
          state={state}
          unitsOnHex={unitsOnHex}
          actingSeat={actingSeat}
          canAct={canAct}
          selectedUnit={move.selectedUnit}
          canCarryOnHex={move.canCarryOnHex}
          pendingCarriedWorkerIds={pendingCarriedWorkerIds}
        />
        <HexResourcesList
          resourcesOnHex={resourcesOnHex}
          canCarryOnHex={move.canCarryOnHex}
          pendingCarriedResourceIds={pendingCarriedResourceIds}
        />
      </div>
      {move.isOwnUnitSelected && move.selectedUnit !== undefined ? (
        <ReachableDestinationsBar
          selectedUnit={move.selectedUnit}
          destinations={move.reachableDestinations}
          canStageMore={move.canStageMore}
          pendingCarriedWorkerIds={pendingCarriedWorkerIds}
          pendingCarriedResourceIds={pendingCarriedResourceIds}
        />
      ) : null}
      {isMoveModeActive || pendingMoveSteps.length > 0 ? (
        <MoveDraftControls
          state={state}
          pendingMoveSteps={pendingMoveSteps}
          selectedUnitId={selectedUnitId}
          maxUnits={move.moveCtx.maxUnits || 1}
          canCommitMove={move.canCommitMove}
          isMutating={isMutating}
          onExecuteMove={onExecuteMove}
        />
      ) : null}
    </section>
  );
}
