import { useMemo, type ReactElement } from "react";
import { toBoardStateForMovement } from "#client/board/board-renderer.ts";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getResourcesOnHex,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { FactionId, HexId, StructureKind } from "#engine/types/state.ts";
import {
  formatHexLabel,
  formatHexShort,
  getTerrainYieldLabel,
} from "#shared/hex-labels.ts";
import { getHexDef } from "#engine/data/board.ts";
import { getHexController } from "#engine/rules/control.ts";

export type UnitGroupSummary = {
  readonly seatIndex: number;
  readonly faction: FactionId;
  readonly characters: number;
  readonly mechs: number;
  readonly workers: number;
  readonly containsSelectedUnit: boolean;
};

export type HexPinData = {
  readonly hexId: HexId;
  readonly unitGroups: readonly UnitGroupSummary[];
  readonly structure: {
    readonly kind: StructureKind;
    readonly faction: FactionId;
  } | null;
  readonly resources: readonly (readonly [ResourceType, number])[];
  readonly hasEncounter: boolean;
};

export type Board3DTacticalPinsProps = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly selectedHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly getAssetUrl: (key: string) => string | null;
  readonly onRegisterPin: (hexId: HexId, el: HTMLDivElement | null) => void;
  readonly onSelectHex: (hexId: HexId) => void;
  readonly onSelectHexUnit: (hexId: HexId, seatIndex: number) => void;
};

const RESOURCE_FALLBACK: Readonly<Record<ResourceType, string>> = {
  food: "F",
  wood: "W",
  metal: "M",
  oil: "O",
};

const STRUCTURE_FALLBACK: Readonly<Record<StructureKind, string>> = {
  mill: "Mill",
  armory: "Armory",
  mine: "Mine",
  monument: "Mon",
};

function buildUnitGroupsForHex(params: {
  readonly state: ViewerGameState;
  readonly hexId: HexId;
  readonly selectedUnitId: string | null;
}): readonly UnitGroupSummary[] {
  const boardState = toBoardStateForMovement(params.state);
  const units = getUnitsOnHex(boardState, params.hexId);
  if (units.length === 0) return [];
  const bySeat = new Map<
    number,
    { characters: number; mechs: number; workers: number; selected: boolean }
  >();
  for (const unit of units) {
    const cur = bySeat.get(unit.ownerSeat) ?? {
      characters: 0,
      mechs: 0,
      workers: 0,
      selected: false,
    };
    if (unit.kind === "character") cur.characters += 1;
    else if (unit.kind === "mech") cur.mechs += 1;
    else cur.workers += 1;
    if (unit.id === params.selectedUnitId) cur.selected = true;
    bySeat.set(unit.ownerSeat, cur);
  }
  const out: UnitGroupSummary[] = [];
  for (const [seatIndex, counts] of bySeat.entries()) {
    const player = params.state.players[seatIndex];
    if (player === undefined) continue;
    out.push({
      seatIndex,
      faction: player.faction,
      characters: counts.characters,
      mechs: counts.mechs,
      workers: counts.workers,
      containsSelectedUnit: counts.selected,
    });
  }
  return out;
}

function buildHexPinList(
  state: ViewerGameState,
  selectedUnitId: string | null,
): readonly HexPinData[] {
  const boardState = toBoardStateForMovement(state);
  const pins: HexPinData[] = [];
  for (const hex of BOARD_HEXES) {
    const unitGroups = buildUnitGroupsForHex({
      state,
      hexId: hex.id,
      selectedUnitId,
    });
    const rawStructure = getStructureOnHex(boardState, hex.id);
    const structOwner =
      rawStructure === null ? undefined : state.players[rawStructure.ownerSeat];
    const structure =
      rawStructure === null || structOwner === undefined
        ? null
        : { kind: rawStructure.kind, faction: structOwner.faction };
    const resCounts = new Map<ResourceType, number>();
    for (const r of getResourcesOnHex(boardState, hex.id)) {
      resCounts.set(r.type, (resCounts.get(r.type) ?? 0) + 1);
    }
    const resources = [...resCounts.entries()];
    const hasEncounter = state.encounterTokens.includes(hex.id);
    if (
      !hasEncounter &&
      structure === null &&
      unitGroups.length === 0 &&
      resources.length === 0
    )
      continue;
    pins.push({
      hexId: hex.id,
      unitGroups,
      structure,
      resources,
      hasEncounter,
    });
  }
  return pins;
}

function IconOrBadge({
  url,
  fallback,
  size = 13,
}: {
  readonly url: string | null;
  readonly fallback: string;
  readonly size?: number | undefined;
}): ReactElement {
  return url === null ? (
    <span style={{ fontSize: 10, fontWeight: 700, opacity: 0.9 }}>
      {fallback}
    </span>
  ) : (
    <img
      src={url}
      alt=""
      style={{
        width: size,
        height: size,
        objectFit: "contain",
        display: "block",
      }}
    />
  );
}

function UnitCountSegment({
  iconUrl,
  fallback,
  count,
}: {
  readonly iconUrl: string | null;
  readonly fallback: string;
  readonly count: number;
}): ReactElement | null {
  if (count <= 0) return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
      <IconOrBadge url={iconUrl} fallback={fallback} size={13} />
      <span style={{ fontWeight: 700, fontSize: 11 }}>{String(count)}</span>
    </span>
  );
}

function UnitGroupPill({
  hexId,
  group,
  isActiveOwner,
  getAssetUrl,
  onClick,
}: {
  readonly hexId: HexId;
  readonly group: UnitGroupSummary;
  readonly isActiveOwner: boolean;
  readonly getAssetUrl: (key: string) => string | null;
  readonly onClick: () => void;
}): ReactElement {
  const factionHex = FACTIONS[group.faction].colorHex;
  const emblemUrl = getAssetUrl(`factions/${group.faction}`);
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${FACTIONS[group.faction].name} on ${formatHexShort(hexId)}`}
      style={{
        pointerEvents: "auto",
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "2px 6px",
        borderRadius: 999,
        cursor: "pointer",
        color: "#f8f4ea",
        backgroundColor: group.containsSelectedUnit
          ? "rgba(12, 74, 110, 0.92)"
          : "rgba(18, 15, 12, 0.88)",
        border: group.containsSelectedUnit
          ? "1.5px solid #38bdf8"
          : `1.5px solid ${isActiveOwner ? factionHex : "rgba(212, 168, 79, 0.55)"}`,
        boxShadow: "0 4px 12px rgba(0,0,0,0.55)",
      }}
    >
      <span
        style={{
          width: 14,
          height: 14,
          borderRadius: 99,
          overflow: "hidden",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: factionHex,
        }}
      >
        <IconOrBadge
          url={emblemUrl}
          fallback={group.faction.slice(0, 1).toUpperCase()}
          size={14}
        />
      </span>
      <UnitCountSegment
        iconUrl={getAssetUrl("icons/character")}
        fallback="C"
        count={group.characters}
      />
      <UnitCountSegment
        iconUrl={getAssetUrl("icons/mech")}
        fallback="M"
        count={group.mechs}
      />
      <UnitCountSegment
        iconUrl={getAssetUrl("icons/worker")}
        fallback="W"
        count={group.workers}
      />
    </button>
  );
}

function HexPinCluster({
  pin,
  activeSeat,
  isSelectedHex,
  getAssetUrl,
  onSelectHex,
  onSelectHexUnit,
}: {
  readonly pin: HexPinData;
  readonly activeSeat: number;
  readonly isSelectedHex: boolean;
  readonly getAssetUrl: (key: string) => string | null;
  readonly onSelectHex: (hexId: HexId) => void;
  readonly onSelectHexUnit: (hexId: HexId, seatIndex: number) => void;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 3,
        filter: isSelectedHex
          ? "drop-shadow(0 0 6px rgba(244, 196, 92, 0.75))"
          : undefined,
      }}
    >
      {pin.unitGroups.map((group) => (
        <UnitGroupPill
          key={group.seatIndex}
          hexId={pin.hexId}
          group={group}
          isActiveOwner={group.seatIndex === activeSeat}
          getAssetUrl={getAssetUrl}
          onClick={() => {
            onSelectHexUnit(pin.hexId, group.seatIndex);
          }}
        />
      ))}
      <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
        {pin.structure === null ? null : (
          <button
            type="button"
            onClick={() => {
              onSelectHex(pin.hexId);
            }}
            title={`${pin.structure.kind} on ${formatHexShort(pin.hexId)}`}
            style={{
              pointerEvents: "auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "2px 5px",
              borderRadius: 6,
              cursor: "pointer",
              color: "#f8f4ea",
              backgroundColor: "rgba(22, 18, 15, 0.88)",
              border: `1.5px solid ${FACTIONS[pin.structure.faction].colorHex}`,
              boxShadow: "0 3px 10px rgba(0,0,0,0.5)",
            }}
          >
            <IconOrBadge
              url={getAssetUrl(`icons/${pin.structure.kind}`)}
              fallback={STRUCTURE_FALLBACK[pin.structure.kind]}
              size={13}
            />
          </button>
        )}
        {pin.hasEncounter ? (
          <button
            type="button"
            onClick={() => {
              onSelectHex(pin.hexId);
            }}
            title={`Encounter on ${formatHexShort(pin.hexId)}`}
            style={{
              pointerEvents: "auto",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "2px 5px",
              borderRadius: 999,
              cursor: "pointer",
              color: "#fef08a",
              backgroundColor: "rgba(20, 83, 45, 0.92)",
              border: "1.5px solid #facc15",
              boxShadow: "0 3px 10px rgba(0,0,0,0.5)",
            }}
          >
            <IconOrBadge
              url={getAssetUrl("icons/encounter")}
              fallback="?"
              size={13}
            />
          </button>
        ) : null}
        {pin.resources.length === 0 ? null : (
          <button
            type="button"
            onClick={() => {
              onSelectHex(pin.hexId);
            }}
            title={`Resources on ${formatHexShort(pin.hexId)}`}
            style={{
              pointerEvents: "auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 6px",
              borderRadius: 999,
              cursor: "pointer",
              color: "#fde68a",
              backgroundColor: "rgba(18, 15, 12, 0.88)",
              border: "1px solid rgba(212, 168, 79, 0.55)",
              boxShadow: "0 3px 10px rgba(0,0,0,0.5)",
            }}
          >
            {pin.resources.map(([kind, count]) => (
              <span
                key={kind}
                style={{ display: "inline-flex", alignItems: "center", gap: 2 }}
              >
                <IconOrBadge
                  url={getAssetUrl(`icons/${kind}`)}
                  fallback={RESOURCE_FALLBACK[kind]}
                  size={12}
                />
                <span style={{ fontSize: 10, fontWeight: 700 }}>
                  {String(count)}
                </span>
              </span>
            ))}
          </button>
        )}
      </div>
    </div>
  );
}

export function HoverHexCard({
  state,
  hoveredHexId,
  getAssetUrl,
}: {
  readonly state: ViewerGameState;
  readonly hoveredHexId: HexId;
  readonly getAssetUrl: (key: string) => string | null;
}): ReactElement {
  const boardState = toBoardStateForMovement(state);
  const def = getHexDef(hoveredHexId);
  const controllerSeat = getHexController(boardState, hoveredHexId);
  const controller =
    controllerSeat === null ? undefined : state.players[controllerSeat];
  const emblemUrl =
    controller === undefined
      ? null
      : getAssetUrl(`factions/${controller.faction}`);
  const units = getUnitsOnHex(boardState, hoveredHexId);
  const structure = getStructureOnHex(boardState, hoveredHexId);
  const resources = getResourcesOnHex(boardState, hoveredHexId);
  const charCount = units.filter((u) => u.kind === "character").length;
  const mechCount = units.filter((u) => u.kind === "mech").length;
  const workerCount = units.filter((u) => u.kind === "worker").length;

  return (
    <div className="board-3d-hover-card">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <strong style={{ color: "#f4c45c" }}>
          {formatHexLabel(hoveredHexId)}
        </strong>
        <span
          style={{
            padding: "1px 6px",
            borderRadius: 4,
            backgroundColor: "rgba(212,168,79,0.16)",
            color: "#e5bc66",
            fontSize: 10,
          }}
        >
          {getTerrainYieldLabel(def.terrain)}
        </span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {emblemUrl === null ? (
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: 99,
              backgroundColor:
                controller === undefined
                  ? "#57534e"
                  : FACTIONS[controller.faction].colorHex,
            }}
          />
        ) : (
          <img
            src={emblemUrl}
            alt=""
            style={{ width: 18, height: 18, objectFit: "contain" }}
          />
        )}
        <span>
          {controller === undefined ? "Uncontrolled" : controller.displayName}
        </span>
        {state.encounterTokens.includes(hoveredHexId) ? (
          <span
            style={{
              marginInlineStart: "auto",
              padding: "1px 6px",
              borderRadius: 4,
              backgroundColor: "#14532d",
              color: "#fde047",
              fontSize: 10,
            }}
          >
            Encounter
          </span>
        ) : null}
      </div>
      {units.length > 0 ? (
        <div style={{ color: "#d6d3d1" }}>
          Units: {charCount}C · {mechCount}M · {workerCount}W
        </div>
      ) : null}
      {structure === null ? null : (
        <div style={{ color: "#e7e5e4", textTransform: "capitalize" }}>
          Structure: {structure.kind}
        </div>
      )}
      {resources.length > 0 ? (
        <div style={{ color: "#fcd34d" }}>
          Resources: {resources.map((r) => r.type).join(", ")}
        </div>
      ) : null}
    </div>
  );
}

export function Board3DTacticalPins({
  state,
  activeSeat,
  selectedHexId,
  selectedUnitId,
  getAssetUrl,
  onRegisterPin,
  onSelectHex,
  onSelectHexUnit,
}: Board3DTacticalPinsProps): ReactElement {
  const pins = useMemo(
    () => buildHexPinList(state, selectedUnitId),
    [state, selectedUnitId],
  );

  return (
    <div
      aria-label="Tactical board pins"
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        overflow: "hidden",
        zIndex: 9,
      }}
    >
      {pins.map((pin) => (
        <div
          key={pin.hexId}
          ref={(el) => {
            onRegisterPin(pin.hexId, el);
          }}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            display: "none",
            flexDirection: "column",
            alignItems: "center",
            willChange: "transform",
            pointerEvents: "none",
          }}
        >
          <HexPinCluster
            pin={pin}
            activeSeat={activeSeat}
            isSelectedHex={pin.hexId === selectedHexId}
            getAssetUrl={getAssetUrl}
            onSelectHex={onSelectHex}
            onSelectHexUnit={onSelectHexUnit}
          />
        </div>
      ))}
    </div>
  );
}
