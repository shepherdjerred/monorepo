import type { Label, Project, Task } from "@shepherdjerred/facet-protocol";
import { WorkspaceDialog } from "#app/workspace-dialog.tsx";
import { effectiveCivilDay, type CivilDay } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import { wallTimeForIso } from "#workspace/task-schedule.ts";
import {
  moveTaskTrees,
  type CommandHandler,
} from "#workspace/workspace-commands.ts";
import { DatePickerPanel } from "./date-picker-popover.tsx";
import { Icon } from "./icons.tsx";
import { buildScheduleUpdate } from "./tasks/task-row-helpers.ts";

export type TaskQuickModal =
  | { kind: "schedule"; task: Task }
  | { kind: "labels"; task: Task }
  | { kind: "move"; task: Task }
  | null;

export function TaskQuickActionDialog(props: {
  modal: TaskQuickModal;
  allTasks: readonly Task[];
  projects: readonly Project[];
  labels: readonly Label[];
  today: CivilDay;
  timeZone: string;
  onCommand: CommandHandler;
  onClose: () => void;
}) {
  const { modal } = props;
  if (modal === null) return null;

  if (modal.kind === "schedule") {
    const due = effectiveCivilDay(modal.task, props.timeZone) ?? "";
    return (
      <WorkspaceDialog
        title={`Schedule ${modal.task.title}`}
        className="quick-popover-dialog"
        onDismiss={props.onClose}
      >
        <div className="quick-modal-header">
          <h2>Schedule · {modal.task.title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            onClick={props.onClose}
          >
            <Icon name="close" />
          </button>
        </div>
        <DatePickerPanel
          today={props.today}
          value={due}
          time={
            modal.task.due_datetime === undefined ||
            modal.task.due_datetime === ""
              ? ""
              : wallTimeForIso(modal.task.due_datetime, props.timeZone)
          }
          recurrenceRule={modal.task.recurrence_rule ?? ""}
          recurrenceBasis={modal.task.recurrence_basis}
          showTime
          showRepeat
          onSelect={(result) => {
            void props.onCommand(
              {
                type: "TaskUpdate",
                args: buildScheduleUpdate(modal.task, result, props.timeZone),
              },
              { notice: "Updated schedule" },
            );
          }}
          onClose={props.onClose}
        />
      </WorkspaceDialog>
    );
  }

  if (modal.kind === "labels") {
    return (
      <WorkspaceDialog
        title={`Labels for ${modal.task.title}`}
        className="quick-popover-dialog"
        onDismiss={props.onClose}
      >
        <div className="quick-modal-header">
          <h2>Labels · {modal.task.title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            onClick={props.onClose}
          >
            <Icon name="close" />
          </button>
        </div>
        {props.labels.length === 0 ? (
          <p className="feature-note">No labels created yet.</p>
        ) : (
          <div className="chip-menu">
            {props.labels.map((label) => {
              const checked = modal.task.label_ids.includes(label.id);
              return (
                <label key={label.id} className="chip-menu-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...new Set([...modal.task.label_ids, label.id])]
                        : modal.task.label_ids.filter((id) => id !== label.id);
                      void props.onCommand({
                        type: "TaskUpdate",
                        args: { id: modal.task.id, label_ids: next },
                      });
                    }}
                  />
                  <span
                    className="swatch"
                    style={{ backgroundColor: swatchColor(label.color) }}
                  />
                  <span>{label.name}</span>
                </label>
              );
            })}
          </div>
        )}
      </WorkspaceDialog>
    );
  }

  return (
    <WorkspaceDialog
      title={`Move ${modal.task.title}`}
      className="quick-popover-dialog"
      onDismiss={props.onClose}
    >
      <div className="quick-modal-header">
        <h2>Move · {modal.task.title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close"
          onClick={props.onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="chip-menu">
        {props.projects.some((p) => p.is_inbox) ? null : (
          <button
            type="button"
            className={`chip-menu-item${modal.task.project_id === "" ? " is-active" : ""}`}
            onClick={() => {
              const tasks = moveTaskTrees(
                props.allTasks,
                [modal.task.id],
                "",
                "",
              );
              void props.onCommand(
                { type: "TaskMove", args: { tasks } },
                { notice: "Moved to Inbox" },
              );
              props.onClose();
            }}
          >
            <Icon name="tray" />
            <span>Inbox</span>
          </button>
        )}
        {props.projects.map((project) => (
          <button
            key={project.id}
            type="button"
            className={`chip-menu-item${modal.task.project_id === project.id ? " is-active" : ""}`}
            onClick={() => {
              const tasks = moveTaskTrees(
                props.allTasks,
                [modal.task.id],
                project.id,
                "",
              );
              void props.onCommand(
                { type: "TaskMove", args: { tasks } },
                { notice: `Moved to ${project.name}` },
              );
              props.onClose();
            }}
          >
            <span
              className="task-project-hash"
              style={{ color: swatchColor(project.color) }}
            >
              <Icon name={project.is_inbox ? "tray" : "hash"} />
            </span>
            <span>{project.name}</span>
          </button>
        ))}
      </div>
    </WorkspaceDialog>
  );
}
