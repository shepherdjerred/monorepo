import { createStore } from "@xstate/store";
import { useSelector } from "@xstate/store-react";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { HexId } from "#engine/types/state.ts";

export type UiDrawer = "none" | "objectives" | "log" | "factory" | "tracks";

export type LeftPanelView =
  "faction" | "stars" | "popularity" | "power" | "combat";

export const LEFT_PANEL_VIEWS: readonly LeftPanelView[] = [
  "faction",
  "stars",
  "popularity",
  "power",
  "combat",
];

export type CameraMode = "3d" | "2d";

export type BoardPickMode = "produce" | "trade" | "deploy" | "build";

export type UiStoreContext = {
  readonly selectedHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly activeDrawer: UiDrawer;
  readonly leftPanelView: LeftPanelView;
  readonly leftPanelCollapsed: boolean;
  readonly replaySeq: number | null;
  readonly hotseatSeatIndex: number | null;
  readonly cameraMode: CameraMode;
  readonly boardPickMode: BoardPickMode | null;
  readonly boardPickMaxCount: number;
  readonly boardPickedHexIds: readonly HexId[];
  readonly hoveredHexId: HexId | null;
  readonly audioMuted: boolean;
  readonly musicVolume: number;
  readonly sfxVolume: number;
  readonly matDockCollapsed: boolean;
  readonly showHexGrid: boolean;
  readonly showTacticalPins: boolean;
};

const initialContext: UiStoreContext = {
  selectedHexId: null,
  selectedUnitId: null,
  pendingMoveSteps: [],
  pendingCarriedWorkerIds: [],
  pendingCarriedResourceIds: [],
  activeDrawer: "none",
  leftPanelView: "faction",
  leftPanelCollapsed: false,
  replaySeq: null,
  hotseatSeatIndex: null,
  cameraMode: "3d",
  boardPickMode: null,
  boardPickMaxCount: 1,
  boardPickedHexIds: [],
  hoveredHexId: null,
  audioMuted: false,
  musicVolume: 0.35,
  sfxVolume: 0.7,
  matDockCollapsed: false,
  showHexGrid: true,
  showTacticalPins: true,
};

function toggleId(list: readonly string[], id: string): readonly string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

function toggleCappedHexId(
  list: readonly HexId[],
  hexId: HexId,
  maxCount: number,
): readonly HexId[] {
  if (list.includes(hexId)) {
    return list.filter((item) => item !== hexId);
  }
  if (maxCount <= 0) {
    return [];
  }
  if (maxCount === 1) {
    return [hexId];
  }
  if (list.length >= maxCount) {
    return list;
  }
  return [...list, hexId];
}

export const uiStore = createStore({
  context: initialContext,
  on: {
    selectHex: (context, event: { readonly hexId: HexId | null }) => ({
      ...context,
      selectedHexId: event.hexId,
    }),
    selectUnit: (context, event: { readonly unitId: string | null }) => ({
      ...context,
      selectedUnitId: event.unitId,
      pendingCarriedWorkerIds: [],
      pendingCarriedResourceIds: [],
    }),
    toggleCarryWorker: (context, event: { readonly workerId: string }) => ({
      ...context,
      pendingCarriedWorkerIds: toggleId(
        context.pendingCarriedWorkerIds,
        event.workerId,
      ),
    }),
    toggleCarryResource: (context, event: { readonly resourceId: string }) => ({
      ...context,
      pendingCarriedResourceIds: toggleId(
        context.pendingCarriedResourceIds,
        event.resourceId,
      ),
    }),
    setPendingCarriedWorkers: (
      context,
      event: { readonly workerIds: readonly string[] },
    ) => ({
      ...context,
      pendingCarriedWorkerIds: [...event.workerIds],
    }),
    setPendingCarriedResources: (
      context,
      event: { readonly resourceIds: readonly string[] },
    ) => ({
      ...context,
      pendingCarriedResourceIds: [...event.resourceIds],
    }),
    addMoveStep: (context, event: { readonly step: MoveStepInput }) => {
      const withoutUnit = context.pendingMoveSteps.filter(
        (existing) => existing.unitId !== event.step.unitId,
      );
      return {
        ...context,
        selectedHexId: event.step.toHexId,
        selectedUnitId: null,
        pendingMoveSteps: [...withoutUnit, event.step],
        pendingCarriedWorkerIds: [],
        pendingCarriedResourceIds: [],
      };
    },
    updateMoveStepCargo: (
      context,
      event: {
        readonly unitId: string;
        readonly carriedWorkerIds: readonly string[];
        readonly carriedResourceIds: readonly string[];
      },
    ) => ({
      ...context,
      pendingMoveSteps: context.pendingMoveSteps.map((step) =>
        step.unitId === event.unitId
          ? {
              ...step,
              carriedWorkerIds: [...event.carriedWorkerIds],
              carriedResourceIds: [...event.carriedResourceIds],
            }
          : step,
      ),
    }),
    removeMoveStep: (context, event: { readonly unitId: string }) => ({
      ...context,
      pendingMoveSteps: context.pendingMoveSteps.filter(
        (step) => step.unitId !== event.unitId,
      ),
    }),
    removeLastMoveStep: (context) => ({
      ...context,
      pendingMoveSteps: context.pendingMoveSteps.slice(0, -1),
    }),
    clearMoveDraft: (context) => ({
      ...context,
      selectedUnitId: null,
      pendingMoveSteps: [],
      pendingCarriedWorkerIds: [],
      pendingCarriedResourceIds: [],
    }),
    setDrawer: (context, event: { readonly drawer: UiDrawer }) => ({
      ...context,
      activeDrawer: event.drawer,
    }),
    setLeftPanelView: (context, event: { readonly view: LeftPanelView }) => ({
      ...context,
      leftPanelView: event.view,
      leftPanelCollapsed: false,
    }),
    cycleLeftPanelView: (context, event: { readonly direction: 1 | -1 }) => {
      const currentIdx = LEFT_PANEL_VIEWS.indexOf(context.leftPanelView);
      const len = LEFT_PANEL_VIEWS.length;
      const safeIdx = currentIdx === -1 ? 0 : currentIdx;
      const nextIdx = (safeIdx + event.direction + len) % len;
      const nextView = LEFT_PANEL_VIEWS[nextIdx] ?? "faction";
      return {
        ...context,
        leftPanelView: nextView,
        leftPanelCollapsed: false,
      };
    },
    toggleLeftPanelCollapsed: (context) => ({
      ...context,
      leftPanelCollapsed: !context.leftPanelCollapsed,
    }),
    setReplaySeq: (context, event: { readonly seq: number | null }) => ({
      ...context,
      replaySeq: event.seq,
    }),
    setHotseatSeat: (
      context,
      event: { readonly seatIndex: number | null },
    ) => ({
      ...context,
      hotseatSeatIndex: event.seatIndex,
    }),
    setCameraMode: (context, event: { readonly mode: CameraMode }) => ({
      ...context,
      cameraMode: event.mode,
    }),
    setBoardPickMode: (
      context,
      event: {
        readonly mode: BoardPickMode | null;
        readonly maxCount?: number | undefined;
      },
    ) => ({
      ...context,
      boardPickMode: event.mode,
      boardPickMaxCount: event.maxCount ?? 1,
      boardPickedHexIds: [],
    }),
    toggleBoardPickedHex: (
      context,
      event: { readonly hexId: HexId; readonly maxCount: number },
    ) => ({
      ...context,
      boardPickedHexIds: toggleCappedHexId(
        context.boardPickedHexIds,
        event.hexId,
        event.maxCount,
      ),
    }),
    clearBoardPick: (context) => ({
      ...context,
      boardPickMode: null,
      boardPickMaxCount: 1,
      boardPickedHexIds: [],
    }),
    setHoveredHex: (context, event: { readonly hexId: HexId | null }) => ({
      ...context,
      hoveredHexId: event.hexId,
    }),
    setAudioMuted: (context, event: { readonly muted: boolean }) => ({
      ...context,
      audioMuted: event.muted,
    }),
    setMusicVolume: (context, event: { readonly volume: number }) => ({
      ...context,
      musicVolume: event.volume,
    }),
    setSfxVolume: (context, event: { readonly volume: number }) => ({
      ...context,
      sfxVolume: event.volume,
    }),
    setMatDockCollapsed: (context, event: { readonly collapsed: boolean }) => ({
      ...context,
      matDockCollapsed: event.collapsed,
    }),
    toggleHexGrid: (context) => ({
      ...context,
      showHexGrid: !context.showHexGrid,
    }),
    toggleTacticalPins: (context) => ({
      ...context,
      showTacticalPins: !context.showTacticalPins,
    }),
  },
});

export function useUiSelector<T>(
  selector: (snapshot: { readonly context: UiStoreContext }) => T,
): T {
  return useSelector(uiStore, selector);
}
