import type { Label, Project, Task } from "@shepherdjerred/facet-protocol";
import { useState } from "react";
import { formatMonthDay } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import {
  moveTaskTrees,
  type CommandHandler,
} from "#workspace/workspace-commands.ts";
import { Icon } from "#ui/icons.tsx";
import { PRIORITY_OPTIONS } from "./task-row-helpers.ts";

export function TaskSecondaryMeta(props: {
  isRecurring: boolean;
  deadline: string;
  subtasksDone: number;
  subtasksTotal: number;
  commentCount: number;
  labels: readonly Label[];
}) {
  return (
    <>
      {props.isRecurring ? (
        <span className="task-meta-item">
          <Icon name="repeat" />
          <span className="visually-hidden">Recurring</span>
        </span>
      ) : null}
      {props.deadline === "" ? null : (
        <span className="task-meta-item task-deadline">
          <Icon name="flag" />
          <time dateTime={props.deadline}>
            {formatMonthDay(props.deadline)}
          </time>
        </span>
      )}
      {props.subtasksTotal === 0 ? null : (
        <span className="task-meta-item">
          <Icon name="subtasks" />
          <span>
            {props.subtasksDone}/{props.subtasksTotal}
          </span>
        </span>
      )}
      {props.commentCount === 0 ? null : (
        <span className="task-meta-item">
          <Icon name="comment" />
          <span>{props.commentCount}</span>
        </span>
      )}
      {props.labels.map((label) => {
        const color = swatchColor(label.color);
        return (
          <span
            key={label.id}
            className="task-meta-item task-label-chip"
            style={color === undefined ? undefined : { color }}
          >
            <Icon name="tag" />
            <span>{label.name}</span>
          </span>
        );
      })}
    </>
  );
}

export function InlineSubtasks(props: {
  parent: Task;
  subtasks: readonly Task[];
  canWrite: boolean;
  onOpen: (task: Task) => void;
  onCommand?: CommandHandler | undefined;
}) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);

  async function addSubtask(): Promise<void> {
    if (adding || props.onCommand === undefined || title.trim() === "") return;
    setAdding(true);
    try {
      const ok = await props.onCommand(
        {
          type: "TaskAdd",
          args: {
            title: title.trim(),
            project_id: props.parent.project_id,
            parent_id: props.parent.id,
            ...(props.parent.section_id === undefined
              ? {}
              : { section_id: props.parent.section_id }),
          },
        },
        { tempId: `tmp-${crypto.randomUUID()}`, notice: "Added subtask" },
      );
      if (ok) setTitle("");
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="inline-subtasks">
      <ul className="inline-subtasks-list">
        {props.subtasks.map((child) => (
          <li
            key={child.id}
            className="inline-subtask-item"
            data-priority={child.priority}
            data-completed={child.completed ? "true" : "false"}
          >
            <label className="complete complete-sm">
              <input
                type="checkbox"
                checked={child.completed}
                disabled={!props.canWrite || props.onCommand === undefined}
                aria-label={`${child.completed ? "Reopen" : "Complete"} ${child.title}`}
                onChange={() => {
                  if (props.onCommand === undefined) return;
                  void props.onCommand(
                    child.completed
                      ? { type: "TaskUncomplete", args: { id: child.id } }
                      : {
                          type: "TaskComplete",
                          args: {
                            id: child.id,
                            completed_at: new Date().toISOString(),
                          },
                        },
                  );
                }}
              />
            </label>
            <button
              type="button"
              className={`inline-subtask-title${child.completed ? " is-done" : ""}`}
              onClick={() => {
                props.onOpen(child);
              }}
            >
              {child.title}
            </button>
          </li>
        ))}
      </ul>
      {props.canWrite && props.onCommand !== undefined ? (
        <form
          className="inline-subtask-add"
          onSubmit={(event) => {
            event.preventDefault();
            void addSubtask();
          }}
        >
          <Icon name="plus" />
          <input
            type="text"
            value={title}
            placeholder="Add sub-task…"
            aria-label={`Add subtask to ${props.parent.title}`}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
          {title.trim() === "" ? null : (
            <button type="submit" className="text-button" disabled={adding}>
              Add
            </button>
          )}
        </form>
      ) : null}
    </div>
  );
}

export function RowMoreMenu(props: {
  task: Task;
  projects: readonly Project[];
  allTasks: readonly Task[];
  onCommand: CommandHandler;
  onToggle: () => void;
  onAskDelete?: ((task: Task) => void) | undefined;
  onClose: () => void;
}) {
  return (
    <div className="row-menu">
      <div className="row-menu-section">
        <span className="row-menu-label">Priority</span>
        <div className="row-menu-priorities">
          {PRIORITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`priority-choice${props.task.priority === option.value ? " is-active" : ""}`}
              data-priority={option.value}
              aria-label={option.label}
              onClick={() => {
                void props.onCommand({
                  type: "TaskUpdate",
                  args: { id: props.task.id, priority: option.value },
                });
                props.onClose();
              }}
            >
              <Icon name="flag" />
              <span>{option.short}</span>
            </button>
          ))}
        </div>
      </div>
      {props.projects.length > 0 ? (
        <label className="row-menu-select">
          <span>Move to project</span>
          <select
            value={props.task.project_id}
            onChange={(event) => {
              const targetProject = event.target.value;
              const tasks = moveTaskTrees(
                props.allTasks,
                [props.task.id],
                targetProject,
                "",
              );
              void props.onCommand(
                { type: "TaskMove", args: { tasks } },
                { notice: "Moved task" },
              );
              props.onClose();
            }}
          >
            {props.projects.some((p) => p.is_inbox) ? null : (
              <option value="">Inbox</option>
            )}
            {props.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="row-menu-actions">
        <button
          type="button"
          className="row-menu-item"
          onClick={() => {
            props.onToggle();
            props.onClose();
          }}
        >
          <Icon name="check" />
          <span>{props.task.completed ? "Reopen task" : "Complete task"}</span>
        </button>
        {props.onAskDelete === undefined ? null : (
          <button
            type="button"
            className="row-menu-item is-danger"
            onClick={() => {
              props.onClose();
              props.onAskDelete?.(props.task);
            }}
          >
            <Icon name="trash" />
            <span>Delete task</span>
          </button>
        )}
      </div>
    </div>
  );
}
