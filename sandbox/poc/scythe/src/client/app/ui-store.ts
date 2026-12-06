import { createStore } from "@xstate/store";
import { useSelector } from "@xstate/store-react";
import {
  readAudioPreferences,
  saveAudioPreferences,
  type AudioPreferences,
} from "./audio-preferences.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { HexId } from "#engine/types/state.ts";

export type UiDrawer = "none" | "objectives" | "log" | "factory" | "score";

export type UiStoreContext = {
  readonly gameId: string | null;
  readonly selectedHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly activeDrawer: UiDrawer;
  readonly historyTurnStart: number | null;
  readonly replaySeq: number | null;
  readonly hotseatSeatIndex: number | null;
  readonly hoveredHexId: HexId | null;
  readonly audio: AudioPreferences;
  readonly showHexGrid: boolean;
};

const initialContext: UiStoreContext = {
  gameId: null,
  selectedHexId: null,
  selectedUnitId: null,
  pendingMoveSteps: [],
  pendingCarriedWorkerIds: [],
  pendingCarriedResourceIds: [],
  activeDrawer: "none",
  historyTurnStart: null,
  replaySeq: null,
  hotseatSeatIndex: null,
  hoveredHexId: null,
  audio: readAudioPreferences(),
  showHexGrid: true,
};

function toggleId(list: readonly string[], id: string): readonly string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

export const uiStore = createStore({
  context: initialContext,
  on: {
    openGame: (context, game: { readonly gameId: string | null }) => ({
      ...initialContext,
      gameId: game.gameId,
      showHexGrid: context.showHexGrid,
      audio: context.audio,
    }),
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
        selectedHexId: null,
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
    restoreMoveDraft: (
      context,
      event: {
        draft: Pick<
          UiStoreContext,
          | "pendingMoveSteps"
          | "selectedUnitId"
          | "selectedHexId"
          | "pendingCarriedWorkerIds"
          | "pendingCarriedResourceIds"
        >;
      },
    ) => ({
      ...context,
      ...event.draft,
    }),
    clearMoveDraft: (context) => ({
      ...context,
      selectedUnitId: null,
      selectedHexId: null,
      pendingMoveSteps: [],
      pendingCarriedWorkerIds: [],
      pendingCarriedResourceIds: [],
    }),
    setDrawer: (
      context,
      event: { readonly drawer: UiDrawer; readonly turnStart?: number },
    ) => ({
      ...context,
      activeDrawer: event.drawer,
      historyTurnStart: event.turnStart ?? null,
      replaySeq: event.drawer === "log" ? context.replaySeq : null,
    }),
    setReplaySeq: (context, event: { readonly seq: number | null }) => ({
      ...context,
      replaySeq: event.seq,
      historyTurnStart: null,
    }),
    setHotseatSeat: (
      context,
      event: { readonly seatIndex: number | null },
    ) => ({
      ...context,
      hotseatSeatIndex: event.seatIndex,
    }),
    setHoveredHex: (context, event: { readonly hexId: HexId | null }) => ({
      ...context,
      hoveredHexId: event.hexId,
    }),
    setAudio: (
      context,
      event: { readonly changes: Partial<AudioPreferences> },
      enqueue,
    ) => {
      const audio = { ...context.audio, ...event.changes };
      enqueue.effect(() => {
        saveAudioPreferences(audio);
      });
      return { ...context, audio };
    },
    toggleHexGrid: (context) => ({
      ...context,
      showHexGrid: !context.showHexGrid,
    }),
  },
});

export function useUiSelector<T>(
  selector: (snapshot: { readonly context: UiStoreContext }) => T,
): T {
  return useSelector(uiStore, selector);
}
