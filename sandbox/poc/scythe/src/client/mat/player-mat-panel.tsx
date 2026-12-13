import { useState, type CSSProperties, type ReactElement } from "react";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import { useBoardPicker } from "#client/app/board-interaction.ts";
import { BottomActionComposer } from "#client/mat/mat-action-composers.tsx";
import { TopActionComposer } from "#client/mat/top-action-composer.tsx";
import { PrintedTopChoices, type TopBranch } from "./printed-top-choices.tsx";
import { MatPhysicalColumns } from "./mat-physical-columns.tsx";
import { MatEdgeTabs } from "./mat-edge-tabs.tsx";
import "#client/styles/mat-workspace.css";
import { useMatTools } from "./mat-pieces.tsx";
import type { TurnAvailability } from "./turn-availability.ts";
import { getHexDef } from "#engine/data/board.ts";
import {
  PLAYER_MATS,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { HexId } from "#engine/types/state.ts";

type PlayerMatPanelProps = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly flags: TurnAvailability;
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
  readonly onSwitchColumn: (nextSectionIndex: 0 | 1 | 2 | 3) => void;
};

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
  readonly flags: TurnAvailability;
  readonly activeSectionDef: PlayerMatSectionDef | null;
  readonly workerHexIds: readonly HexId[];
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
  readonly onSwitchColumn: (next: 0 | 1 | 2 | 3) => void;
}): ReactElement {
  const triggerSfx = useTriggerSfx();
  const [branch, setBranch] = useState<TopBranch>(null);
  const canSelect =
    flags.canActiveAct && state.turn.selectedSectionIndex === null;
  const canSwitch =
    flags.canActiveAct &&
    state.turn.selectedSectionIndex !== null &&
    !state.turn.topRowCompleted &&
    state.turn.canUndoStep;
  const showCombatChooser =
    flags.isActiveSeat &&
    state.turn.pendingCombats.length > 1 &&
    state.turn.activeCombat === null;

  useBoardPicker(
    showCombatChooser && !isMutating
      ? {
          label: "Choose a battle to resolve",
          eligibleHexIds: state.turn.pendingCombats,
          onPick: (hexId) => {
            onCommand({
              type: "SELECT_COMBAT_HEX",
              seatIndex: player.seatIndex,
              hexId,
            });
          },
        }
      : null,
  );
  const topSection = flags.showTop ? activeSectionDef : null;
  const { face } = useMatTools();
  const style: CSSProperties & { "--column-center": string } = {
    "--column-center":
      String(((flags.activeNumericSection ?? 0) + 0.5) * 25) + "%",
  };
  return (
    <div className={"mat-tableau " + face + "-tableau"} style={style}>
      {showCombatChooser && (
        <strong>Choose a highlighted battle on the map.</strong>
      )}
      <MatPhysicalColumns
        state={state}
        player={player}
        activeNumericSection={flags.activeNumericSection}
        canSelect={canSelect}
        canSwitch={canSwitch}
        isMutating={isMutating}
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
      >
        {topSection !== null && (
          <PrintedTopChoices
            state={state}
            player={player}
            section={topSection}
            canReceiveGoods={workerHexIds.some(
              (id) => getHexDef(id).terrain !== "home",
            )}
            isMutating={isMutating}
            branch={branch}
            onBranch={setBranch}
            onCommand={onCommand}
          />
        )}
      </MatPhysicalColumns>
      {topSection !== null && (
        <TopActionComposer
          branch={branch}
          onBack={() => {
            setBranch(null);
          }}
          state={state}
          player={player}
          section={topSection}
          workerHexIds={workerHexIds}
          isMutating={isMutating}
          onCommand={onCommand}
        />
      )}
      {activeSectionDef !== null && flags.showBottom ? (
        <BottomActionComposer
          state={state}
          player={player}
          section={activeSectionDef}
          workerHexIds={workerHexIds}
          isMutating={isMutating}
          onCommand={onCommand}
        />
      ) : null}
      {state.turn.selectedSectionIndex === "factory" &&
        flags.canActiveAct &&
        !state.turn.topRowCompleted && (
          <button
            type="button"
            className="turn-link"
            disabled={isMutating}
            onClick={() => {
              onCommand({ type: "SKIP_TOP_ROW", seatIndex: player.seatIndex });
            }}
          >
            Skip top action
          </button>
        )}
    </div>
  );
}

export function PlayerMatPanel({
  state,
  player,
  flags,
  isMutating,
  onCommand,
  onSwitchColumn,
}: PlayerMatPanelProps): ReactElement {
  const mat = PLAYER_MATS[player.playerMat];
  const workerHexIds = getWorkerHexIds(state, player.seatIndex);
  const activeSectionDef =
    flags.activeNumericSection === null
      ? null
      : (mat.sections[flags.activeNumericSection] ?? null);
  return (
    <section
      className="mat-dock-shell physical-dock"
      aria-label={mat.name + " player mat"}
    >
      <MatEdgeTabs player={player} />
      <MatDockBody
        key={`${String(player.seatIndex)}:${String(state.turn.roundNumber)}:${String(flags.activeNumericSection)}`}
        state={state}
        player={player}
        flags={flags}
        activeSectionDef={activeSectionDef}
        workerHexIds={workerHexIds}
        isMutating={isMutating}
        onCommand={onCommand}
        onSwitchColumn={onSwitchColumn}
      />
    </section>
  );
}
