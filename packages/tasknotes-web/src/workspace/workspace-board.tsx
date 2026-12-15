import { Priority, type Task } from "@shepherdjerred/facet-protocol";
import { useId, useRef, useState } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import { DatePickerPanel } from "#ui/date-picker-popover.tsx";
import { Icon } from "#ui/icons.tsx";
import { Popover } from "#ui/popover.tsx";
import { isCivilDay, type CivilDay } from "./civil-day.ts";
import { moveTaskSchedule } from "./task-schedule.ts";
import { WorkspaceBoardCard } from "./helpers/workspace-board-card.tsx";
import { moveTaskTrees, type CommandHandler } from "./workspace-commands.ts";
import {
  activeLabels,
  activeProjects,
  defaultProjectPreferences,
  globalPriorityBoardColumns,
  projectGroups,
  type ProjectPreferences,
} from "./workspace.ts";
import "./workspace-features.css";

type BoardProps = {
  data: WorkspaceData;
  projectId: string | null;
  today: CivilDay;
  timeZone: string;
  preferences?: ProjectPreferences;
  canWrite?: boolean;
  onOpenTask: (task: Task) => void;
  taskHref?: (task: Task) => string;
  onCommand: CommandHandler;
  onToggle: (task: Task) => void;
  onAskDelete?: (task: Task) => void;
};

type Column = {
  id: string;
  title: string;
  tasks: Task[];
  section?: string;
  priority?: Priority;
};
const noSectionId = "no-section";

function boardColumns(props: BoardProps): Column[] {
  if (props.projectId === null) {
    const groups = globalPriorityBoardColumns(props.data);
    return Object.values(Priority).map((priority) => ({
      id: priority,
      title:
        priority === Priority.P4
          ? "No priority"
          : `Priority ${priority.slice(1)}`,
      tasks:
        groups.find((group) => group.id === `board.priority.${priority}`)
          ?.tasks ?? [],
      priority,
    }));
  }
  const projectId = props.projectId;
  const preferences = props.preferences ?? defaultProjectPreferences;
  if (preferences.grouping === "priority") {
    const groups = projectGroups(props.data, projectId, "", preferences);
    return Object.values(Priority).map((priority) => ({
      id: priority,
      title:
        priority === Priority.P4
          ? "No priority"
          : `Priority ${priority.slice(1)}`,
      tasks:
        groups.find((group) => group.id === `project.${projectId}.${priority}`)
          ?.tasks ?? [],
      priority,
    }));
  }
  const groups = projectGroups(props.data, projectId, "", preferences);
  const columns = groups.map((group) => ({
    id: group.sectionId ?? noSectionId,
    title: group.title,
    tasks: group.tasks,
    section: group.sectionId ?? "",
  }));
  return columns.some((group) => group.section === "")
    ? columns
    : [
        { id: noSectionId, title: "No section", tasks: [], section: "" },
        ...columns,
      ];
}

function AddBoardTask({
  column,
  onCommand,
  projectId,
}: {
  column: Column;
  projectId: string;
  onCommand: CommandHandler;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  if (!open) {
    return (
      <button
        type="button"
        className="board-add-trigger"
        onClick={() => {
          setOpen(true);
          globalThis.setTimeout(() => {
            inputRef.current?.focus();
          }, 0);
        }}
      >
        <Icon name="plus" />
        <span>Add task</span>
      </button>
    );
  }

  async function submit() {
    if (pending || title.trim() === "") return;
    setPending(true);
    try {
      const accepted = await onCommand(
        {
          type: "TaskAdd",
          args: {
            title: title.trim(),
            project_id: projectId,
            ...((column.section ?? "") === ""
              ? {}
              : { section_id: column.section ?? "" }),
            ...(column.priority === undefined
              ? {}
              : { priority: column.priority }),
          },
        },
        { tempId: `tmp-${crypto.randomUUID()}`, notice: "Added task" },
      );
      if (accepted) {
        setTitle("");
        inputRef.current?.focus();
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="board-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setTitle("");
          setOpen(false);
        }
      }}
    >
      <label htmlFor={inputId} className="visually-hidden">
        Add task to {column.title}
      </label>
      <input
        ref={inputRef}
        id={inputId}
        value={title}
        placeholder="Task name…"
        onChange={(event) => {
          setTitle(event.target.value);
        }}
      />
      <div className="board-add-actions">
        <button
          type="button"
          className="secondary capture-btn-sm"
          onClick={() => {
            setTitle("");
            setOpen(false);
          }}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="primary capture-btn-sm"
          disabled={pending || title.trim() === ""}
        >
          Add task
        </button>
      </div>
    </form>
  );
}

export function WorkspaceBoard(props: BoardProps) {
  const columns = boardColumns(props);
  const dragged = useRef<string | undefined>(undefined);
  const [dropColumnId, setDropColumnId] = useState<string | null>(null);
  const canWrite = props.canWrite !== false;
  const projects = activeProjects(props.data.projects);
  const labels = activeLabels(props.data.labels);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const labelById = new Map(labels.map((l) => [l.id, l]));
  const inboxId = projects.find((p) => p.is_inbox)?.id ?? "";
  const defaultProjectId = props.projectId ?? inboxId;

  const subtaskStats = new Map<string, { done: number; total: number }>();
  for (const task of props.data.tasks) {
    if (
      !task.is_deleted &&
      task.parent_id !== undefined &&
      task.parent_id !== ""
    ) {
      const current = subtaskStats.get(task.parent_id) ?? { done: 0, total: 0 };
      current.total += 1;
      if (task.completed) current.done += 1;
      subtaskStats.set(task.parent_id, current);
    }
  }

  function move(task: Task, column: Column) {
    if (column.priority === undefined && props.projectId !== null) {
      const tasks = moveTaskTrees(
        props.data.tasks,
        [task.id],
        props.projectId,
        column.section ?? "",
      );
      void props.onCommand(
        { type: "TaskMove", args: { tasks } },
        { notice: `Moved to ${column.title}` },
      );
    } else if (column.priority !== undefined) {
      void props.onCommand(
        {
          type: "TaskUpdate",
          args: { id: task.id, priority: column.priority },
        },
        { notice: "Changed priority" },
      );
    }
  }

  const columnInfos = columns.map((c) => ({ id: c.id, title: c.title }));
  const isGlobalBoard = props.projectId === null;

  return (
    <div
      className="board-canvas"
      role="region"
      aria-label={isGlobalBoard ? "Priority board" : "Project board"}
      tabIndex={0}
    >
      {columns.map((column) => (
        <section
          key={column.id}
          className={`board-column${dropColumnId === column.id ? " is-drop-target" : ""}`}
          data-priority={column.priority}
          onDragOver={(event) => {
            if (canWrite && dragged.current !== undefined) {
              event.preventDefault();
              if (dropColumnId !== column.id) setDropColumnId(column.id);
            }
          }}
          onDragLeave={(event) => {
            const related = event.relatedTarget;
            if (
              !(related instanceof Node) ||
              !event.currentTarget.contains(related)
            ) {
              setDropColumnId((current) =>
                current === column.id ? null : current,
              );
            }
          }}
          onDrop={(event) => {
            setDropColumnId(null);
            if (!canWrite || dragged.current === undefined) return;
            event.preventDefault();
            const task = props.data.tasks.find(
              (candidate) => candidate.id === dragged.current,
            );
            if (
              task !== undefined &&
              !column.tasks.some((candidate) => candidate.id === task.id)
            ) {
              move(task, column);
            }
            dragged.current = undefined;
          }}
        >
          <header className="board-column-header">
            {column.priority === undefined ? null : (
              <span
                className="board-priority-dot"
                data-priority={column.priority}
                aria-hidden="true"
              />
            )}
            <h2>{column.title}</h2>
            <span className="board-column-count">{column.tasks.length}</span>
          </header>

          {column.tasks.length === 0 ? null : (
            <ul className="board-card-list">
              {column.tasks.map((task, position) => {
                const stats = subtaskStats.get(task.id);
                return (
                  <WorkspaceBoardCard
                    key={task.id}
                    task={task}
                    columnId={column.id}
                    columns={columnInfos}
                    columnTasks={column.tasks}
                    position={position}
                    project={projectById.get(task.project_id)}
                    labels={task.label_ids.flatMap(
                      (id) => labelById.get(id) ?? [],
                    )}
                    subtasksDone={stats?.done ?? 0}
                    subtasksTotal={stats?.total ?? 0}
                    showProjectBadge={isGlobalBoard}
                    canWrite={canWrite}
                    canReorder={
                      column.priority === undefined &&
                      (props.preferences?.sort ?? "manual") === "manual"
                    }
                    today={props.today}
                    timeZone={props.timeZone}
                    taskHref={props.taskHref}
                    onOpenTask={props.onOpenTask}
                    onToggle={props.onToggle}
                    onMoveToColumn={(target, columnId) => {
                      const next = columns.find((item) => item.id === columnId);
                      if (next !== undefined) move(target, next);
                    }}
                    onCommand={props.onCommand}
                    onAskDelete={props.onAskDelete}
                    onDragStart={() => {
                      dragged.current = task.id;
                    }}
                    onDragEnd={() => {
                      dragged.current = undefined;
                      setDropColumnId(null);
                    }}
                  />
                );
              })}
            </ul>
          )}

          {canWrite ? (
            <AddBoardTask
              column={column}
              projectId={defaultProjectId}
              onCommand={props.onCommand}
            />
          ) : null}
        </section>
      ))}
    </div>
  );
}

export function BulkSchedule({
  tasks,
  timeZone,
  today,
  onCommand,
}: {
  tasks: Task[];
  timeZone: string;
  today: CivilDay;
  onCommand: CommandHandler;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const eligible = tasks.filter((task) => !task.completed && !task.is_deleted);

  async function submit(target: CivilDay) {
    if (busy || eligible.length === 0 || !isCivilDay(target)) return;
    setBusy(true);
    try {
      const count = eligible.length;
      const accepted = await onCommand(
        {
          type: "TaskReschedule",
          args: {
            tasks: eligible.map((task) =>
              moveTaskSchedule(task, target, timeZone),
            ),
          },
        },
        {
          notice:
            count === 1
              ? "Rescheduled task"
              : `Rescheduled ${count.toString()} tasks`,
        },
      );
      if (accepted) setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return eligible.length === 0 ? null : (
    <Popover
      open={open}
      onClose={() => {
        setOpen(false);
      }}
      align="end"
      label="Reschedule tasks"
      trigger={
        <button
          type="button"
          className="reschedule-trigger"
          disabled={busy}
          aria-expanded={open}
          onClick={() => {
            setOpen((current) => !current);
          }}
        >
          Reschedule
        </button>
      }
    >
      <DatePickerPanel
        today={today}
        value=""
        onSelect={(result) => {
          if (result.dueDate !== "") void submit(result.dueDate);
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    </Popover>
  );
}
