import { useId, useLayoutEffect, useState, type ReactElement } from "react";
import { ChevronDown, ChevronUp, Gauge, Lock, RotateCcw } from "lucide-react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import {
  type BoardPickMode,
  uiStore,
  useUiSelector,
} from "#client/app/ui-store.ts";
import {
  BottomActionComposer,
  TopActionComposer,
} from "#client/mat/mat-action-composers.tsx";
import {
  MatPhysicalColumns,
  type UpgradePreviewTarget,
} from "#client/mat/mat-physical-columns.tsx";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  PLAYER_MATS,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type {
  HexId,
  MechAbilityId,
  StructureKind,
} from "#engine/types/state.ts";
import { formatHexShort } from "#shared/hex-labels.ts";

type PlayerMatPanelProps = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly actingSeat: number;
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
  readonly onUndo: (mode: "step" | "turn") => void;
  readonly onSwitchColumn: (nextSectionIndex: 0 | 1 | 2 | 3) => void;
};

const ABILITY_META: Readonly<
  Record<MechAbilityId, { readonly name: string; readonly hint: string }>
> = {
  riverwalk: { name: "Riverwalk", hint: "Cross rivers onto faction terrains" },
  submerge: { name: "Submerge", hint: "Move to/from Lakes like tunnels" },
  camaraderie: {
    name: "Camaraderie",
    hint: "Lose no Popularity when winning combat",
  },
  underpass: { name: "Underpass", hint: "Move between Mountains and Tunnels" },
  disarm: { name: "Disarm", hint: "Defender loses 2 Power before combat" },
  wayfare: { name: "Wayfare", hint: "Move from Tunnels to any Tunnel or Home" },
  scout: { name: "Scout", hint: "Steal 1 opponent Combat Card before combat" },
  township: { name: "Township", hint: "Villages act as Tunnels for movement" },
  peoples_army: {
    name: "People's Army",
    hint: "Workers grant +1 Combat Card slot",
  },
  seawalk: { name: "Seawalk", hint: "Cross rivers onto Lakes and Forests" },
  artillery: { name: "Artillery", hint: "Pay 1 Power -> opponent -2 Power" },
  speed: { name: "Speed", hint: "Character & Mechs gain +1 movement range" },
};

const STRUCTURE_HINTS: Readonly<
  Record<StructureKind, { readonly label: string; readonly hint: string }>
> = {
  mill: { label: "Mill", hint: "Produces even without Workers" },
  monument: { label: "Monument", hint: "+1 Popularity on Bolster" },
  armory: { label: "Armory", hint: "+1 Power on Trade" },
  mine: { label: "Mine", hint: "Acts as a Tunnel for movement" },
};
const STRUCTURE_KINDS: readonly StructureKind[] = [
  "mill",
  "monument",
  "armory",
  "mine",
];

function getSectionUpgrades(
  player: ViewerPlayerState,
  idx: number,
  slot: 0 | 1,
): number {
  return player.upgradesDone.filter((u) => Number(u.split(":")[slot]) === idx)
    .length;
}

function getWorkerHexIds(
  state: ViewerGameState,
  seatIndex: number,
): readonly HexId[] {
  return [
    ...new Set(
      Object.values(state.units).flatMap((u) =>
        u.ownerSeat === seatIndex && u.kind === "worker" && u.location !== null
          ? [u.location]
          : [],
      ),
    ),
  ];
}

function PieceReservesBar({
  state,
  player,
}: {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const faction = FACTIONS[player.faction];
  const workerUnits = Object.values(state.units).filter(
    (u) => u.ownerSeat === player.seatIndex && u.kind === "worker",
  );
  const reserveWorkers = workerUnits.filter((u) => u.location === null).length;
  const workerIcon = mode === "steam" ? getAssetUrl("icons/worker") : null;

  return (
    <div className="reserves-strip" aria-label="Piece reserves">
      <span
        className="reserve-chip"
        title={`${String(reserveWorkers)} Workers left in supply (${String(workerUnits.length - reserveWorkers)} on board)`}
      >
        {workerIcon === null ? (
          "W"
        ) : (
          <img src={workerIcon} alt="" width={14} height={14} />
        )}
        <span>
          Workers: {String(reserveWorkers)}/{String(workerUnits.length)}
        </span>
      </span>
      {faction.mechAbilities.map((ab) => {
        const unlocked = player.unlockedMechAbilities.includes(ab);
        const iconUrl =
          mode === "steam"
            ? getAssetUrl(`abilities/${player.faction}_${ab}`)
            : null;
        const meta = ABILITY_META[ab];
        return (
          <span
            key={ab}
            className={`mech-ability-badge ${unlocked ? "" : "is-locked"}`}
            title={`${meta.name}: ${meta.hint}${unlocked ? " (Deployed)" : " (In Reserve)"}`}
          >
            {iconUrl === null ? (
              ab === "speed" ? (
                <Gauge size={13} />
              ) : null
            ) : (
              <img
                src={iconUrl}
                alt=""
                width={15}
                height={15}
                style={{ borderRadius: "3px", objectFit: "cover" }}
              />
            )}
            <span>{meta.name}</span>
            {unlocked ? null : <Lock size={10} />}
          </span>
        );
      })}
      {STRUCTURE_KINDS.map((kind) => {
        const built = Object.values(state.structures).find(
          (s) =>
            s.ownerSeat === player.seatIndex &&
            s.kind === kind &&
            s.location !== null,
        );
        const iconUrl = mode === "steam" ? getAssetUrl(`icons/${kind}`) : null;
        const meta = STRUCTURE_HINTS[kind];
        const statusText =
          built?.location === null || built?.location === undefined
            ? " (Unbuilt)"
            : ` (Built @ ${formatHexShort(built.location)})`;
        return (
          <span
            key={kind}
            className={`reserve-chip ${built === undefined ? "" : "is-built"}`}
            title={`${meta.label}: ${meta.hint}${statusText}`}
          >
            {iconUrl === null ? null : (
              <img src={iconUrl} alt="" width={13} height={13} />
            )}
            <span>{meta.label}</span>
          </span>
        );
      })}
    </div>
  );
}

function hasTurnInterrupt(state: ViewerGameState): boolean {
  return (
    state.turn.activeCombat !== null ||
    state.turn.pendingCombats.length > 0 ||
    state.turn.pendingEncounter !== null ||
    state.turn.pendingFactoryClaim
  );
}

function canOfferOverlap(
  state: ViewerGameState,
  player: ViewerPlayerState,
  canActiveAct: boolean,
): boolean {
  const notFactory = state.turn.selectedSectionIndex !== "factory";
  return (
    state.config.allowSimultaneousOverlap &&
    state.phase === "playing" &&
    canActiveAct &&
    state.turn.overlapPriorSeat === null &&
    state.turn.topRowCompleted &&
    !state.turn.bottomRowCompleted &&
    player.stars.length < 5 &&
    notFactory
  );
}

function deriveMatFlags(
  state: ViewerGameState,
  player: ViewerPlayerState,
  actingSeat: number,
) {
  const isActiveSeat = actingSeat === state.turn.activeSeat;
  const isOverlapPrior =
    actingSeat === state.turn.overlapPriorSeat &&
    !state.turn.overlapPriorBottomDone;
  const numericSelected =
    typeof state.turn.selectedSectionIndex === "number"
      ? state.turn.selectedSectionIndex
      : null;
  const activeNumericSection = isOverlapPrior
    ? state.turn.overlapPriorSectionIndex
    : numericSelected;
  const hasPendingInterrupt = hasTurnInterrupt(state);
  const canActiveAct = isActiveSeat && !hasPendingInterrupt;
  const hasSection = activeNumericSection !== null;
  const canFinishTurn =
    canActiveAct &&
    state.turn.topRowCompleted &&
    state.turn.selectedSectionIndex !== null &&
    state.turn.overlapPriorSeat === null;
  return {
    isActiveSeat,
    isOverlapPrior,
    activeNumericSection,
    hasPendingInterrupt,
    showTop: canActiveAct && hasSection && !state.turn.topRowCompleted,
    showBottom:
      hasSection &&
      (isOverlapPrior ||
        (canActiveAct &&
          state.turn.topRowCompleted &&
          !state.turn.bottomRowCompleted)),
    canOverlap: canOfferOverlap(state, player, canActiveAct),
    canEndTurn: isOverlapPrior || canFinishTurn,
  };
}

function resolvePickSync(
  section: PlayerMatSectionDef | null,
  player: ViewerPlayerState,
  showTop: boolean,
  showBottom: boolean,
): { readonly mode: BoardPickMode | null; readonly maxCount: number } {
  if (section === null) {
    return { mode: null, maxCount: 1 };
  }
  if (showTop && section.top.action === "produce") {
    return {
      mode: "produce",
      maxCount:
        getSectionUpgrades(player, section.sectionIndex, 0) >= 2 ? 3 : 2,
    };
  }
  if (showTop && section.top.action === "trade") {
    return { mode: "trade", maxCount: 2 };
  }
  if (showBottom && section.bottom.action === "deploy") {
    return { mode: "deploy", maxCount: 1 };
  }
  if (showBottom && section.bottom.action === "build") {
    return { mode: "build", maxCount: 1 };
  }
  return { mode: null, maxCount: 1 };
}

function MoveAutoTuckStrip({
  state,
  player,
  section,
  isMutating,
  onCommand,
  onUndo,
  onExpand,
}: {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly section: PlayerMatSectionDef;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
  readonly onUndo: (mode: "step" | "turn") => void;
  readonly onExpand: () => void;
}): ReactElement {
  const upgrades = getSectionUpgrades(player, section.sectionIndex, 0);
  return (
    <div className="move-tuck-strip">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.45rem",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "0.4rem",
          }}
        >
          <span className="action-pawn-marker">Move / Gain Active</span>
          <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
            Click units on map to move up to {upgrades >= 2 ? "3" : "2"} units,
            or gain coins:
          </span>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem" }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isMutating}
            onClick={() => {
              onCommand({
                type: "TOP_MOVE",
                seatIndex: player.seatIndex,
                mode: "gain_coin",
                steps: [],
              });
            }}
          >
            Gain +${upgrades >= 1 ? "2" : "1"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={isMutating}
            onClick={() => {
              onCommand({ type: "SKIP_TOP_ROW", seatIndex: player.seatIndex });
            }}
          >
            Skip Top-Row
          </button>
          {state.turn.canUndoStep ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={isMutating}
              onClick={() => {
                onUndo("step");
              }}
            >
              <RotateCcw size={12} /> Change Column
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={onExpand}>
            Expand Mat
          </button>
        </div>
      </div>
      <PieceReservesBar state={state} player={player} />
    </div>
  );
}

function TurnActionsRow({
  seatIndex,
  flags,
  isMutating,
  onCommand,
}: {
  readonly seatIndex: number;
  readonly flags: ReturnType<typeof deriveMatFlags>;
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
}): ReactElement | null {
  const triggerSfx = useTriggerSfx();
  if (!flags.canOverlap && !flags.canEndTurn) {
    return null;
  }
  return (
    <div className="mat-turn-actions-row">
      {flags.canOverlap ? (
        <button
          className="btn btn-sm"
          disabled={isMutating}
          onClick={() => {
            onCommand({ type: "HAND_OFF_OVERLAP", seatIndex });
          }}
          type="button"
        >
          Hand Off Overlap
        </button>
      ) : null}
      {flags.canEndTurn ? (
        <button
          className="btn btn-sm btn-primary"
          disabled={isMutating}
          onClick={() => {
            triggerSfx("sfx_turn_end");
            onCommand({ type: "END_TURN", seatIndex });
          }}
          type="button"
        >
          {flags.isOverlapPrior ? "Skip Bottom & Close Overlap" : "End Turn"}
        </button>
      ) : null}
    </div>
  );
}

function MatDockBody({
  state,
  player,
  flags,
  activeSectionDef,
  workerHexIds,
  isMutating,
  onCommand,
  onSwitchColumn,
}: {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly flags: ReturnType<typeof deriveMatFlags>;
  readonly activeSectionDef: PlayerMatSectionDef | null;
  readonly workerHexIds: readonly HexId[];
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
  readonly onSwitchColumn: (next: 0 | 1 | 2 | 3) => void;
}): ReactElement {
  const triggerSfx = useTriggerSfx();
  const [upgradePreview, setUpgradePreview] =
    useState<UpgradePreviewTarget>(null);
  const canSelect =
    flags.isActiveSeat &&
    !flags.hasPendingInterrupt &&
    state.turn.selectedSectionIndex === null;
  const canSwitch =
    flags.isActiveSeat &&
    !flags.hasPendingInterrupt &&
    state.turn.selectedSectionIndex !== null &&
    !state.turn.topRowCompleted &&
    state.turn.canUndoStep;
  const showCombatChooser =
    flags.isActiveSeat &&
    state.turn.pendingCombats.length > 1 &&
    state.turn.activeCombat === null;

  return (
    <>
      {showCombatChooser ? (
        <div className="action-composer">
          <strong>Choose Next Combat Hex</strong>
          <div className="pill-list">
            {state.turn.pendingCombats.map((hexId) => (
              <button
                key={hexId}
                type="button"
                className="btn btn-sm btn-danger"
                disabled={isMutating}
                onClick={() => {
                  onCommand({
                    type: "SELECT_COMBAT_HEX",
                    seatIndex: player.seatIndex,
                    hexId,
                  });
                }}
              >
                Resolve Combat @ {formatHexShort(hexId)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <MatPhysicalColumns
        state={state}
        player={player}
        activeNumericSection={flags.activeNumericSection}
        canSelect={canSelect}
        canSwitch={canSwitch}
        isMutating={isMutating}
        upgradePreview={upgradePreview}
        onChoose={(sectionIndex) => {
          triggerSfx("sfx_click_button");
          onCommand({
            type: "CHOOSE_SECTION",
            seatIndex: player.seatIndex,
            sectionIndex,
          });
        }}
        onSwitch={(sectionIndex) => {
          triggerSfx("sfx_click_button");
          onSwitchColumn(sectionIndex);
        }}
      />
      {activeSectionDef !== null && flags.showTop ? (
        <TopActionComposer
          state={state}
          player={player}
          section={activeSectionDef}
          workerHexIds={workerHexIds}
          isMutating={isMutating}
          onCommand={onCommand}
        />
      ) : null}
      {activeSectionDef !== null && flags.showBottom ? (
        <BottomActionComposer
          state={state}
          player={player}
          section={activeSectionDef}
          workerHexIds={workerHexIds}
          isMutating={isMutating}
          onCommand={onCommand}
          onPreviewUpgrade={setUpgradePreview}
        />
      ) : null}
      <TurnActionsRow
        flags={flags}
        isMutating={isMutating}
        onCommand={onCommand}
        seatIndex={player.seatIndex}
      />
    </>
  );
}

function MatUndoControl({
  state,
  isMutating,
  onUndo,
}: {
  readonly state: ViewerGameState;
  readonly isMutating: boolean;
  readonly onUndo: (mode: "step" | "turn") => void;
}): ReactElement | null {
  const triggerSfx = useTriggerSfx();
  if (state.turn.canUndoStep) {
    return (
      <button
        type="button"
        className="btn btn-sm"
        disabled={isMutating}
        onClick={() => {
          triggerSfx("sfx_click_button");
          onUndo("step");
        }}
      >
        <RotateCcw size={12} /> Undo{" "}
        {state.turn.lastUndoableActionLabel ?? "Step"}
      </button>
    );
  }
  return state.turn.undoBlockedReason === null ? null : (
    <span className="badge badge-warn" title={state.turn.undoBlockedReason}>
      Undo Locked: {state.turn.undoBlockedReason}
    </span>
  );
}

export function PlayerMatPanel({
  state,
  player,
  actingSeat,
  isMutating,
  onCommand,
  onUndo,
  onSwitchColumn,
}: PlayerMatPanelProps): ReactElement {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();
  const triggerSfx = useTriggerSfx();
  const collapsed = useUiSelector((s) => s.context.matDockCollapsed);
  const [expandedTurnKey, setExpandedTurnKey] = useState<string | null>(null);
  const currentTurnKey = `${String(state.turn.roundNumber)}:${String(state.turn.activeSeat)}`;
  const moveExpanded = expandedTurnKey === currentTurnKey;

  const faction = FACTIONS[player.faction];
  const mat = PLAYER_MATS[player.playerMat];
  const matArtUrl =
    mode === "steam"
      ? (getAssetUrl(`mats/player_${player.playerMat}`) ??
        getAssetUrl(`mats/faction_${player.faction}`))
      : null;
  const workerHexIds = getWorkerHexIds(state, player.seatIndex);
  const flags = deriveMatFlags(state, player, actingSeat);
  const activeSectionDef =
    flags.activeNumericSection === null
      ? null
      : (mat.sections[flags.activeNumericSection] ?? null);
  const pickSync = resolvePickSync(
    activeSectionDef,
    player,
    flags.showTop,
    flags.showBottom,
  );
  const isAutoTuckedMove =
    flags.showTop &&
    activeSectionDef?.top.action === "move_gain" &&
    !moveExpanded;

  useLayoutEffect(() => {
    if (pickSync.mode === null) {
      uiStore.trigger.clearBoardPick();
      return;
    }
    uiStore.trigger.setBoardPickMode({
      mode: pickSync.mode,
      maxCount: pickSync.maxCount,
    });
    return () => {
      uiStore.trigger.clearBoardPick();
    };
  }, [pickSync.mode, pickSync.maxCount]);

  return (
    <section className="mat-dock-shell" aria-labelledby={`${baseId}-heading`}>
      <div className="mat-header-strip">
        {matArtUrl === null ? null : (
          <img src={matArtUrl} alt="" className="mat-header-bg" />
        )}
        <div
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <h2
            id={`${baseId}-heading`}
            style={{
              margin: 0,
              fontSize: "0.86rem",
              color: "var(--accent-brass)",
            }}
          >
            {player.displayName} — {faction.name} / {mat.name}
          </h2>
          {player.aiDifficulty === null ? null : (
            <span
              className="ai-badge"
              title={`AI Commander (${player.aiDifficulty})`}
            >
              AI · {player.aiDifficulty === "easy" ? "Easy" : "Med"}
            </span>
          )}
          <span className="badge" title={faction.factionAbilityDescription}>
            {faction.factionAbilityName}
          </span>
        </div>
        <div
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "0.35rem",
          }}
        >
          <MatUndoControl
            state={state}
            isMutating={isMutating}
            onUndo={onUndo}
          />
          {isAutoTuckedMove ? null : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                triggerSfx("sfx_click_button");
                uiStore.trigger.setMatDockCollapsed({ collapsed: !collapsed });
              }}
            >
              {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {collapsed ? "Show Mat" : "Hide Mat"}
            </button>
          )}
        </div>
      </div>

      {isAutoTuckedMove ? (
        <MoveAutoTuckStrip
          state={state}
          player={player}
          section={activeSectionDef}
          isMutating={isMutating}
          onCommand={onCommand}
          onUndo={onUndo}
          onExpand={() => {
            setExpandedTurnKey(currentTurnKey);
          }}
        />
      ) : collapsed ? null : (
        <MatDockBody
          state={state}
          player={player}
          flags={flags}
          activeSectionDef={activeSectionDef}
          workerHexIds={workerHexIds}
          isMutating={isMutating}
          onCommand={onCommand}
          onSwitchColumn={onSwitchColumn}
        />
      )}
    </section>
  );
}
