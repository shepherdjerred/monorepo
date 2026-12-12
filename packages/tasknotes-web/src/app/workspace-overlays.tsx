import type { Task } from "@shepherdjerred/facet-protocol";
import type { Blocker } from "react-router";
import { workspaceEngine } from "#sync/workspace-engine.ts";
import type { WorkspaceData } from "#sync/sync.ts";
import { CommandPalette } from "#ui/command-palette.tsx";
import {
  TaskQuickActionDialog,
  type TaskQuickModal,
} from "#ui/quick-action-popovers.tsx";
import { ShortcutsModal } from "#ui/shortcuts-modal.tsx";
import type { CivilDay } from "#workspace/civil-day.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import {
  activeLabels,
  activeProjects,
  type Destination,
} from "#workspace/workspace.ts";
import { reportAction } from "./ui-action.ts";
import { UndoSnackbar } from "./undo-snackbar.tsx";
import type { UndoAction } from "./undo.ts";
import { DecisionDialog } from "./workspace-dialog.tsx";
import { BoardDeleteDialog } from "./workspace-parts.tsx";

export function WorkspaceOverlays(props: {
  data: WorkspaceData;
  canWrite: boolean;
  today: CivilDay;
  timeZone: string;
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  quickModal: TaskQuickModal;
  undo: UndoAction | null;
  selected: Task | null;
  routeTaskId: string | null;
  taskToDelete: Task | null;
  blocker: Blocker;
  onClosePalette: () => void;
  onCloseShortcuts: () => void;
  onCloseQuickModal: () => void;
  onDestination: (destination: Destination) => void;
  onOpenTask: (task: Task) => void;
  onCloseTask: () => void;
  onCapture: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
  onCommand: CommandHandler;
  onPerformUndo: () => Promise<void>;
  onDismissUndo: () => void;
  onDismissDelete: () => void;
  onClearDirty: () => void;
  onReportError: (message: string) => void;
}) {
  return (
    <>
      <CommandPalette
        open={props.paletteOpen}
        data={props.data}
        canWrite={props.canWrite}
        onClose={props.onClosePalette}
        onDestination={props.onDestination}
        onOpenTask={props.onOpenTask}
        onCapture={props.onCapture}
        onOpenSearch={props.onOpenSearch}
        onOpenSettings={props.onOpenSettings}
        onToggleSidebar={props.onToggleSidebar}
        onOpenShortcuts={props.onOpenShortcuts}
      />

      <ShortcutsModal
        open={props.shortcutsOpen}
        onClose={props.onCloseShortcuts}
      />

      <TaskQuickActionDialog
        modal={props.quickModal}
        allTasks={props.data.tasks}
        projects={activeProjects(props.data.projects)}
        labels={activeLabels(props.data.labels)}
        today={props.today}
        timeZone={props.timeZone}
        onCommand={props.onCommand}
        onClose={props.onCloseQuickModal}
      />

      <UndoSnackbar
        undo={props.undo}
        onUndo={props.onPerformUndo}
        onDismiss={props.onDismissUndo}
      />

      {props.selected === null && props.routeTaskId !== null ? (
        <div className="missing-task" role="status">
          This task is unavailable.
          <button
            type="button"
            className="text-button"
            onClick={props.onCloseTask}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {props.blocker.state === "blocked" ? (
        <DecisionDialog
          title="Discard changes?"
          detail="You have an unsaved task edit."
          action="Discard changes"
          onDismiss={() => {
            props.blocker.reset?.();
          }}
          onDecision={() => {
            const selectedId = props.selected?.id;
            if (selectedId !== undefined) {
              void reportAction(
                () => workspaceEngine.clearDraft(selectedId),
                props.onReportError,
              );
            }
            props.onClearDirty();
            props.blocker.proceed?.();
          }}
        />
      ) : null}

      <BoardDeleteDialog
        task={props.taskToDelete}
        onDismiss={props.onDismissDelete}
        onCommand={props.onCommand}
      />
    </>
  );
}
