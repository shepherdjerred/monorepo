import type { ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { uiStore } from "#client/app/ui-store.ts";
import {
  computeMoveContext,
  toBoardStateForMovement,
} from "#client/board/board-renderer.ts";
import { getResourcesOnHex, getUnitsOnHex } from "#engine/rules/control.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  HexId,
  ResourceEntity,
  UnitEntity,
} from "#engine/types/state.ts";
import {
  formatHexCoord,
  formatHexLabel,
  formatHexShort,
} from "#shared/hex-labels.ts";

export type MoveDraftOverlayBarProps = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly canAct: boolean;
  readonly isMutating: boolean;
  readonly selectedHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly onUndo: ((mode: "step" | "turn") => void) | undefined;
  readonly onPlaySfx: (sfxKey: string) => void;
};

type AvailableCargo = {
  readonly availableWorkers: readonly UnitEntity[];
  readonly availableResources: readonly ResourceEntity[];
};

const BTN_STYLE = {
  padding: "4px 8px",
  borderRadius: 6,
  fontSize: 11,
  fontWeight: 600,
  cursor: "pointer",
  backgroundColor: "rgba(24, 21, 17, 0.9)",
  color: "#f2eadc",
  border: "1px solid rgba(154, 123, 62, 0.45)",
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
} as const;

const RESOURCE_TITLES: Readonly<Record<ResourceType, string>> = {
  food: "Food",
  wood: "Wood",
  metal: "Metal",
  oil: "Oil",
};
const UNIT_FALLBACK_GLYPH: Readonly<Record<UnitEntity["kind"], string>> = {
  character: "★",
  mech: "⚙",
  worker: "♟",
};

function getUnitSfxKey(kind: UnitEntity["kind"]): string {
  if (kind === "character") return "sfx_click_character";
  return kind === "mech" ? "sfx_click_mech" : "sfx_click_worker";
}

function formatUnitShortLabel(
  unit: UnitEntity,
  unitsOnHex: readonly UnitEntity[],
): string {
  if (unit.kind === "character") return "Hero";
  if (unit.kind === "mech") {
    const mechs = unitsOnHex.filter((u) => u.kind === "mech");
    const num =
      unit.mechIndex === null
        ? mechs.findIndex((u) => u.id === unit.id) + 1
        : unit.mechIndex + 1;
    return `Mech #${String(num)}`;
  }
  const workers = unitsOnHex.filter((u) => u.kind === "worker");
  return `Worker #${String(workers.findIndex((u) => u.id === unit.id) + 1)}`;
}

function getClaimedCargoSets(
  pendingMoveSteps: readonly MoveStepInput[],
  excludeUnitId?: string,
) {
  const movedUnitIds = new Set<string>();
  const claimedWorkerIds = new Set<string>();
  const claimedResourceIds = new Set<string>();
  for (const step of pendingMoveSteps) {
    if (step.unitId === excludeUnitId) continue;
    movedUnitIds.add(step.unitId);
    for (const wId of step.carriedWorkerIds) claimedWorkerIds.add(wId);
    for (const rId of step.carriedResourceIds) claimedResourceIds.add(rId);
  }
  return { movedUnitIds, claimedWorkerIds, claimedResourceIds };
}

export function getAvailableCargoForUnit(params: {
  readonly boardState: CanonicalGameState;
  readonly activeSeat: number;
  readonly unit: UnitEntity | undefined;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly excludeUnitId?: string | undefined;
}): AvailableCargo {
  const unit = params.unit;
  if (unit === undefined || unit.location === null)
    return { availableWorkers: [], availableResources: [] };
  const loc = unit.location;
  const { movedUnitIds, claimedWorkerIds, claimedResourceIds } =
    getClaimedCargoSets(params.pendingMoveSteps, params.excludeUnitId);
  const availableWorkers =
    unit.kind === "mech"
      ? getUnitsOnHex(params.boardState, loc).filter(
          (u) =>
            u.ownerSeat === params.activeSeat &&
            u.kind === "worker" &&
            !movedUnitIds.has(u.id) &&
            !claimedWorkerIds.has(u.id),
        )
      : [];
  const availableResources = getResourcesOnHex(params.boardState, loc).filter(
    (r) => !claimedResourceIds.has(r.id),
  );
  return { availableWorkers, availableResources };
}

export function sanitizeCarryIdsForUnit(params: {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly unitId: string;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly workerIds: readonly string[];
  readonly resourceIds: readonly string[];
}): {
  readonly workerIds: readonly string[];
  readonly resourceIds: readonly string[];
} {
  const boardState = toBoardStateForMovement(params.state);
  const { availableWorkers, availableResources } = getAvailableCargoForUnit({
    boardState,
    activeSeat: params.activeSeat,
    unit: params.state.units[params.unitId],
    pendingMoveSteps: params.pendingMoveSteps,
    excludeUnitId: params.unitId,
  });
  const workerSet = new Set(availableWorkers.map((w) => w.id));
  const resourceSet = new Set(availableResources.map((r) => r.id));
  return {
    workerIds: params.workerIds.filter((id) => workerSet.has(id)),
    resourceIds: params.resourceIds.filter((id) => resourceSet.has(id)),
  };
}

function toggleStringId(
  list: readonly string[],
  id: string,
): readonly string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

function AssetGlyph({
  url,
  fallback,
}: {
  readonly url: string | null;
  readonly fallback: string;
}): ReactElement {
  return url === null ? (
    <span aria-hidden="true">{fallback}</span>
  ) : (
    <img
      src={url}
      alt=""
      style={{ width: 13, height: 13, objectFit: "contain", display: "block" }}
    />
  );
}

function UnitHexSwitcher(params: {
  readonly units: readonly UnitEntity[];
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly getAssetUrl: (key: string) => string | null;
  readonly onPlaySfx: (sfxKey: string) => void;
}): ReactElement | null {
  if (params.units.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 4,
        width: "100%",
        justifyContent: "center",
      }}
    >
      <span style={{ color: "#c0b49c", fontSize: 11, fontWeight: 600 }}>
        Units:
      </span>
      {params.units.map((unit) => {
        const isSelected = unit.id === params.selectedUnitId;
        const staged = params.pendingMoveSteps.find(
          (s) => s.unitId === unit.id,
        );
        return (
          <button
            key={unit.id}
            type="button"
            onClick={() => {
              uiStore.send({
                type: "selectUnit",
                unitId: isSelected ? null : unit.id,
              });
              params.onPlaySfx(getUnitSfxKey(unit.kind));
            }}
            style={{
              ...BTN_STYLE,
              backgroundColor: isSelected
                ? "#0c4a6e"
                : "rgba(41, 37, 36, 0.92)",
              borderColor: isSelected
                ? "#38bdf8"
                : staged === undefined
                  ? "#57534e"
                  : "#ca8a04",
              color: isSelected ? "#f0f9ff" : "#f2eadc",
            }}
          >
            <AssetGlyph
              url={params.getAssetUrl(`icons/${unit.kind}`)}
              fallback={UNIT_FALLBACK_GLYPH[unit.kind]}
            />
            <span>{formatUnitShortLabel(unit, params.units)}</span>
            {staged === undefined ? null : (
              <span style={{ color: "#fbbf24", fontSize: 10 }}>
                [Staged → {formatHexCoord(staged.toHexId)}]
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function CargoItemButton(params: {
  readonly label: string;
  readonly carried: boolean;
  readonly blocked: boolean;
  readonly blockedReason: string | undefined;
  readonly iconUrl: string | null;
  readonly fallback: string;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      disabled={params.blocked}
      title={params.blocked ? params.blockedReason : undefined}
      onClick={params.onClick}
      style={{
        ...BTN_STYLE,
        backgroundColor: params.carried ? "#92400e" : "rgba(41, 37, 36, 0.9)",
        borderColor: params.carried ? "#fbbf24" : "#57534e",
        opacity: params.blocked ? 0.45 : 1,
        cursor: params.blocked ? "not-allowed" : "pointer",
      }}
    >
      <AssetGlyph url={params.iconUrl} fallback={params.fallback} />
      <span>
        {params.label}
        {params.carried ? " ✓" : ""}
      </span>
    </button>
  );
}

function CargoBulkButton(params: {
  readonly count: number;
  readonly allOn: boolean;
  readonly blocked: boolean;
  readonly blockedReason: string | undefined;
  readonly clearLabel: string;
  readonly addLabel: string;
  readonly onClick: () => void;
}): ReactElement | null {
  if (params.count <= 1) return null;
  return (
    <button
      type="button"
      disabled={params.blocked}
      title={params.blocked ? params.blockedReason : undefined}
      onClick={params.onClick}
      style={{
        ...BTN_STYLE,
        borderColor: "#b45309",
        color: "#fde68a",
        opacity: params.blocked ? 0.45 : 1,
        cursor: params.blocked ? "not-allowed" : "pointer",
      }}
    >
      {params.allOn ? params.clearLabel : params.addLabel}
    </button>
  );
}

function WorkerCargoButtons({
  availableWorkers,
  selectedWorkerIds,
  disabled,
  disabledReason,
  compact,
  getAssetUrl,
  onChangeWorkers,
}: {
  readonly availableWorkers: readonly UnitEntity[];
  readonly selectedWorkerIds: readonly string[];
  readonly disabled: boolean;
  readonly disabledReason: string | undefined;
  readonly compact: boolean;
  readonly getAssetUrl: (key: string) => string | null;
  readonly onChangeWorkers: (nextIds: readonly string[]) => void;
}): ReactElement | null {
  if (availableWorkers.length === 0) return null;
  const allOn = availableWorkers.every((w) => selectedWorkerIds.includes(w.id));
  return (
    <>
      {availableWorkers.map((w, idx) => {
        const carried = selectedWorkerIds.includes(w.id);
        return (
          <CargoItemButton
            key={w.id}
            label={`Worker #${String(idx + 1)}`}
            carried={carried}
            blocked={!carried && disabled}
            blockedReason={disabledReason}
            iconUrl={getAssetUrl("icons/worker")}
            fallback="♟"
            onClick={() => {
              onChangeWorkers(toggleStringId(selectedWorkerIds, w.id));
            }}
          />
        );
      })}
      <CargoBulkButton
        count={availableWorkers.length}
        allOn={allOn}
        blocked={!allOn && disabled}
        blockedReason={disabledReason}
        clearLabel={compact ? "Clear W" : "Clear"}
        addLabel={compact ? "+ All W" : "Carry All Workers"}
        onClick={() => {
          onChangeWorkers(allOn ? [] : availableWorkers.map((w) => w.id));
        }}
      />
    </>
  );
}

function buildResourceLabels(
  availableResources: readonly ResourceEntity[],
): ReadonlyMap<string, string> {
  const totals = new Map<ResourceType, number>();
  for (const r of availableResources)
    totals.set(r.type, (totals.get(r.type) ?? 0) + 1);
  const seen = new Map<ResourceType, number>();
  const labels = new Map<string, string>();
  for (const r of availableResources) {
    const ordinal = (seen.get(r.type) ?? 0) + 1;
    seen.set(r.type, ordinal);
    const total = totals.get(r.type) ?? 1;
    labels.set(
      r.id,
      total > 1
        ? `${RESOURCE_TITLES[r.type]} #${String(ordinal)}`
        : RESOURCE_TITLES[r.type],
    );
  }
  return labels;
}

function ResourceCargoButtons({
  availableResources,
  selectedResourceIds,
  disabled,
  disabledReason,
  compact,
  getAssetUrl,
  onChangeResources,
}: {
  readonly availableResources: readonly ResourceEntity[];
  readonly selectedResourceIds: readonly string[];
  readonly disabled: boolean;
  readonly disabledReason: string | undefined;
  readonly compact: boolean;
  readonly getAssetUrl: (key: string) => string | null;
  readonly onChangeResources: (nextIds: readonly string[]) => void;
}): ReactElement | null {
  if (availableResources.length === 0) return null;
  const allOn = availableResources.every((r) =>
    selectedResourceIds.includes(r.id),
  );
  const labels = buildResourceLabels(availableResources);
  return (
    <>
      {availableResources.map((r) => {
        const carried = selectedResourceIds.includes(r.id);
        return (
          <CargoItemButton
            key={r.id}
            label={labels.get(r.id) ?? RESOURCE_TITLES[r.type]}
            carried={carried}
            blocked={!carried && disabled}
            blockedReason={disabledReason}
            iconUrl={getAssetUrl(`icons/${r.type}`)}
            fallback={RESOURCE_TITLES[r.type].slice(0, 1)}
            onClick={() => {
              onChangeResources(toggleStringId(selectedResourceIds, r.id));
            }}
          />
        );
      })}
      <CargoBulkButton
        count={availableResources.length}
        allOn={allOn}
        blocked={!allOn && disabled}
        blockedReason={disabledReason}
        clearLabel={compact ? "Clear Res" : "Clear"}
        addLabel={compact ? "+ All Res" : "Carry All Resources"}
        onClick={() => {
          onChangeResources(allOn ? [] : availableResources.map((r) => r.id));
        }}
      />
    </>
  );
}

function CargoToggleGroup(params: {
  readonly availableWorkers: readonly UnitEntity[];
  readonly availableResources: readonly ResourceEntity[];
  readonly selectedWorkerIds: readonly string[];
  readonly selectedResourceIds: readonly string[];
  readonly disabled: boolean;
  readonly disabledReason: string | undefined;
  readonly compact: boolean;
  readonly getAssetUrl: (key: string) => string | null;
  readonly onChangeWorkers: (nextIds: readonly string[]) => void;
  readonly onChangeResources: (nextIds: readonly string[]) => void;
}): ReactElement | null {
  if (
    params.availableWorkers.length === 0 &&
    params.availableResources.length === 0
  )
    return null;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 4,
      }}
    >
      <WorkerCargoButtons
        availableWorkers={params.availableWorkers}
        selectedWorkerIds={params.selectedWorkerIds}
        disabled={params.disabled}
        disabledReason={params.disabledReason}
        compact={params.compact}
        getAssetUrl={params.getAssetUrl}
        onChangeWorkers={params.onChangeWorkers}
      />
      <ResourceCargoButtons
        availableResources={params.availableResources}
        selectedResourceIds={params.selectedResourceIds}
        disabled={params.disabled}
        disabledReason={params.disabledReason}
        compact={params.compact}
        getAssetUrl={params.getAssetUrl}
        onChangeResources={params.onChangeResources}
      />
    </div>
  );
}

function StagedStepCard(params: {
  readonly state: ViewerGameState;
  readonly boardState: CanonicalGameState;
  readonly activeSeat: number;
  readonly isFactoryMove: boolean;
  readonly step: MoveStepInput;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly getAssetUrl: (key: string) => string | null;
  readonly onPlaySfx: (sfxKey: string) => void;
}): ReactElement {
  const unit = params.state.units[params.step.unitId];
  const loc = unit?.location;
  const unitsOnOrigin =
    loc === null || loc === undefined
      ? []
      : getUnitsOnHex(params.boardState, loc);
  const unitLabel =
    unit === undefined
      ? params.step.unitId
      : formatUnitShortLabel(unit, unitsOnOrigin);
  const { availableWorkers, availableResources } = getAvailableCargoForUnit({
    boardState: params.boardState,
    activeSeat: params.activeSeat,
    unit,
    pendingMoveSteps: params.pendingMoveSteps,
    excludeUnitId: params.step.unitId,
  });
  const hasAnyCargo =
    params.step.carriedWorkerIds.length > 0 ||
    params.step.carriedResourceIds.length > 0;
  const canCarryToDest =
    hasAnyCargo ||
    computeReachableHexes(
      params.boardState,
      params.activeSeat,
      params.step.unitId,
      {
        isFactoryMove: params.isFactoryMove,
        hasCarryCargo: true,
      },
    ).has(params.step.toHexId);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "5px 8px",
        borderRadius: 8,
        backgroundColor: "rgba(32, 27, 22, 0.94)",
        border: "1px solid rgba(212, 168, 79, 0.4)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span
          style={{ fontWeight: 600, color: "#fef3c7" }}
          title={formatHexLabel(params.step.toHexId)}
        >
          {unitLabel} (+{String(params.step.carriedWorkerIds.length)}W, +
          {String(params.step.carriedResourceIds.length)} Res) →{" "}
          {formatHexShort(params.step.toHexId)}
        </span>
        <button
          type="button"
          aria-label={`Remove move for ${unitLabel}`}
          onClick={() => {
            uiStore.trigger.removeMoveStep({ unitId: params.step.unitId });
            params.onPlaySfx("sfx_click_button");
          }}
          style={{
            ...BTN_STYLE,
            padding: "1px 6px",
            borderColor: "#78716c",
            color: "#fca5a5",
            marginInlineStart: "auto",
          }}
        >
          ×
        </button>
      </div>
      <CargoToggleGroup
        availableWorkers={availableWorkers}
        availableResources={availableResources}
        selectedWorkerIds={params.step.carriedWorkerIds}
        selectedResourceIds={params.step.carriedResourceIds}
        disabled={!canCarryToDest}
        disabledReason={
          canCarryToDest
            ? undefined
            : "Destination crosses a lake illegally while carrying cargo"
        }
        compact={true}
        getAssetUrl={params.getAssetUrl}
        onChangeWorkers={(workerIds) => {
          uiStore.trigger.updateMoveStepCargo({
            unitId: params.step.unitId,
            carriedWorkerIds: workerIds,
            carriedResourceIds: params.step.carriedResourceIds,
          });
          params.onPlaySfx("sfx_click_button");
        }}
        onChangeResources={(resourceIds) => {
          uiStore.trigger.updateMoveStepCargo({
            unitId: params.step.unitId,
            carriedWorkerIds: params.step.carriedWorkerIds,
            carriedResourceIds: resourceIds,
          });
          params.onPlaySfx("sfx_click_button");
        }}
      />
    </div>
  );
}

function resolveUndoLabel(
  state: ViewerGameState,
  pendingCount: number,
): string {
  if (
    pendingCount === 0 &&
    !state.turn.topRowCompleted &&
    state.turn.selectedSectionIndex !== "factory"
  )
    return "Change Column";
  return state.turn.lastUndoableActionLabel === null
    ? "Undo Step"
    : `Undo ${state.turn.lastUndoableActionLabel}`;
}

function computeMoveBarState(params: MoveDraftOverlayBarProps) {
  const boardState = toBoardStateForMovement(params.state);
  const selUnit =
    params.selectedUnitId === null
      ? undefined
      : params.state.units[params.selectedUnitId];
  const selOwnUnit =
    selUnit?.ownerSeat === params.activeSeat && selUnit.location !== null
      ? selUnit
      : undefined;
  const switcherHex = selOwnUnit?.location ?? params.selectedHexId;
  const switcherUnits =
    switcherHex !== null && params.canAct
      ? getUnitsOnHex(boardState, switcherHex).filter(
          (u) => u.ownerSeat === params.activeSeat,
        )
      : [];
  const showSwitcher =
    params.canAct &&
    ((params.selectedHexId !== null && switcherUnits.length > 0) ||
      (selOwnUnit !== undefined && switcherUnits.length > 1));
  const { availableWorkers, availableResources } = getAvailableCargoForUnit({
    boardState,
    activeSeat: params.activeSeat,
    unit: selOwnUnit,
    pendingMoveSteps: params.pendingMoveSteps,
    excludeUnitId: selOwnUnit?.id,
  });
  const validWorkers = params.pendingCarriedWorkerIds.filter((id) =>
    availableWorkers.some((w) => w.id === id),
  );
  const validResources = params.pendingCarriedResourceIds.filter((id) =>
    availableResources.some((r) => r.id === id),
  );
  const moveCtx = computeMoveContext(params.state, params.activeSeat);
  const canCommit =
    !params.isMutating &&
    params.canAct &&
    params.pendingMoveSteps.length > 0 &&
    (!moveCtx.isFactoryMove || params.pendingMoveSteps.length === 1);
  return {
    boardState,
    isFactoryMove: moveCtx.isFactoryMove,
    switcherUnits,
    showSwitcher,
    availableWorkers,
    availableResources,
    validWorkers,
    validResources,
    canCommit,
  };
}

function MoveBarCommitRow(params: {
  readonly state: ViewerGameState;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly canCommit: boolean;
  readonly isMutating: boolean;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly onUndoStep: (() => void) | null;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
      }}
    >
      {params.pendingMoveSteps.length > 0 ? (
        <>
          <button
            type="button"
            disabled={params.isMutating}
            onClick={() => {
              uiStore.send({ type: "clearMoveDraft" });
            }}
            style={BTN_STYLE}
          >
            Clear
          </button>
          <button
            type="button"
            disabled={!params.canCommit}
            onClick={() => {
              params.onExecuteMove(params.pendingMoveSteps);
            }}
            style={{
              ...BTN_STYLE,
              backgroundColor: params.canCommit ? "#ca8a04" : "#44403c",
              color: params.canCommit ? "#1c1917" : "#a8a29e",
              borderColor: "#f4c45c",
            }}
          >
            {params.isMutating
              ? "Moving..."
              : `Commit Move (${String(params.pendingMoveSteps.length)})`}
          </button>
        </>
      ) : null}
      {params.onUndoStep === null ? null : (
        <button
          type="button"
          disabled={params.isMutating}
          onClick={params.onUndoStep}
          style={BTN_STYLE}
        >
          {resolveUndoLabel(params.state, params.pendingMoveSteps.length)}
        </button>
      )}
    </div>
  );
}

export function MoveDraftOverlayBar(
  params: MoveDraftOverlayBarProps,
): ReactElement | null {
  const { getAssetUrl } = useAssets();
  const bar = computeMoveBarState(params);
  const undoHandler = params.onUndo;
  const onUndoStep =
    undoHandler !== undefined && params.canAct && params.state.turn.canUndoStep
      ? () => {
          undoHandler("step");
          params.onPlaySfx("sfx_click_button");
        }
      : null;
  const hasPreCargo =
    bar.availableWorkers.length > 0 || bar.availableResources.length > 0;
  if (
    onUndoStep === null &&
    !hasPreCargo &&
    !bar.showSwitcher &&
    params.pendingMoveSteps.length === 0
  )
    return null;

  return (
    <div
      className="board-3d-move-bar"
      style={{ maxWidth: "min(760px, max(320px, calc(100vw - 340px)))" }}
    >
      {bar.showSwitcher ? (
        <UnitHexSwitcher
          units={bar.switcherUnits}
          selectedUnitId={params.selectedUnitId}
          pendingMoveSteps={params.pendingMoveSteps}
          getAssetUrl={getAssetUrl}
          onPlaySfx={params.onPlaySfx}
        />
      ) : null}
      {hasPreCargo ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
          }}
        >
          <span style={{ color: "#fbbf24", fontSize: 11, fontWeight: 700 }}>
            Carry along:
          </span>
          <CargoToggleGroup
            availableWorkers={bar.availableWorkers}
            availableResources={bar.availableResources}
            selectedWorkerIds={bar.validWorkers}
            selectedResourceIds={bar.validResources}
            disabled={false}
            disabledReason={undefined}
            compact={false}
            getAssetUrl={getAssetUrl}
            onChangeWorkers={(workerIds) => {
              uiStore.trigger.setPendingCarriedWorkers({ workerIds });
              params.onPlaySfx("sfx_click_button");
            }}
            onChangeResources={(resourceIds) => {
              uiStore.trigger.setPendingCarriedResources({ resourceIds });
              params.onPlaySfx("sfx_click_button");
            }}
          />
        </div>
      ) : null}
      {params.pendingMoveSteps.length > 0 ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            width: "100%",
          }}
        >
          {params.pendingMoveSteps.map((step) => (
            <StagedStepCard
              key={step.unitId}
              state={params.state}
              boardState={bar.boardState}
              activeSeat={params.activeSeat}
              isFactoryMove={bar.isFactoryMove}
              step={step}
              pendingMoveSteps={params.pendingMoveSteps}
              getAssetUrl={getAssetUrl}
              onPlaySfx={params.onPlaySfx}
            />
          ))}
        </div>
      ) : null}
      <MoveBarCommitRow
        state={params.state}
        pendingMoveSteps={params.pendingMoveSteps}
        canCommit={bar.canCommit}
        isMutating={params.isMutating}
        onExecuteMove={params.onExecuteMove}
        onUndoStep={onUndoStep}
      />
    </div>
  );
}
