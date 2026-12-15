import type { Label, Project, Task } from "@shepherdjerred/facet-protocol";
import { useState } from "react";
import { DatePickerPanel } from "#ui/date-picker-popover.tsx";
import { Icon } from "#ui/icons.tsx";
import { Popover } from "#ui/popover.tsx";
import { WorkspaceLink } from "#ui/sidebar-parts.tsx";
import { TaskSecondaryMeta } from "#ui/tasks/task-row-extras.tsx";
import {
  buildScheduleUpdate,
  dueDateTier,
  dueLabel,
  PRIORITY_OPTIONS,
  priorityName,
} from "#ui/tasks/task-row-helpers.ts";
import { effectiveCivilDay, type CivilDay } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import { TaskOrderButtons } from "#workspace/task-order.tsx";
import { wallTimeForIso } from "#workspace/task-schedule.ts";
import { formatDueTime, stripMarkdown } from "./text-preview.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";

export type BoardColumnInfo = {
  id: string;
  title: string;
};

function BoardCardActions(props: {
  task: Task;
  due: CivilDay | undefined;
  columnId: string;
  columns: readonly BoardColumnInfo[];
  columnTasks: readonly Task[];
  position: number;
  canReorder: boolean;
  today: CivilDay;
  timeZone: string;
  onMoveToColumn: (task: Task, columnId: string) => void;
  onCommand: CommandHandler;
  onAskDelete?: ((task: Task) => void) | undefined;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const { task } = props;
  const dueTime =
    task.due_datetime === undefined || task.due_datetime === ""
      ? ""
      : wallTimeForIso(task.due_datetime, props.timeZone);

  return (
    <div
      className={`board-card-actions${menuOpen || scheduleOpen ? " is-pinned" : ""}`}
    >
      <Popover
        open={scheduleOpen}
        onClose={() => {
          setScheduleOpen(false);
        }}
        label={`Schedule ${task.title}`}
        trigger={
          <button
            type="button"
            className="row-action-btn"
            aria-label={`Schedule ${task.title}`}
            onClick={() => {
              setMenuOpen(false);
              setScheduleOpen((open) => !open);
            }}
          >
            <Icon name="calendar" />
          </button>
        }
      >
        <DatePickerPanel
          today={props.today}
          value={props.due ?? ""}
          time={dueTime}
          showTime
          onSelect={(result) => {
            void props.onCommand(
              {
                type: "TaskUpdate",
                args: buildScheduleUpdate(task, result, props.timeZone),
              },
              { notice: "Updated schedule" },
            );
          }}
          onClose={() => {
            setScheduleOpen(false);
          }}
        />
      </Popover>

      <Popover
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        label={`Actions for ${task.title}`}
        trigger={
          <button
            type="button"
            className="row-action-btn"
            aria-label={`Actions for ${task.title}`}
            aria-expanded={menuOpen}
            onClick={() => {
              setScheduleOpen(false);
              setMenuOpen((open) => !open);
            }}
          >
            <Icon name="more" />
          </button>
        }
      >
        <div className="row-menu">
          {props.columns.length > 1 ? (
            <label className="row-menu-select">
              <span>Move to column</span>
              <select
                aria-label="Move task"
                value={props.columnId}
                onChange={(event) => {
                  if (event.target.value !== props.columnId) {
                    props.onMoveToColumn(task, event.target.value);
                    setMenuOpen(false);
                  }
                }}
              >
                {props.columns.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {props.canReorder ? (
            <TaskOrderButtons
              tasks={props.columnTasks}
              position={props.position}
              onCommand={props.onCommand}
            />
          ) : null}

          <div className="row-menu-section">
            <span className="row-menu-label">Priority</span>
            <div className="row-menu-priorities">
              {PRIORITY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`priority-choice${task.priority === option.value ? " is-active" : ""}`}
                  data-priority={option.value}
                  aria-label={option.label}
                  onClick={() => {
                    void props.onCommand({
                      type: "TaskUpdate",
                      args: { id: task.id, priority: option.value },
                    });
                    setMenuOpen(false);
                  }}
                >
                  <Icon name="flag" />
                  <span>{option.short}</span>
                </button>
              ))}
            </div>
          </div>

          {props.onAskDelete === undefined ? null : (
            <button
              type="button"
              className="row-menu-item is-danger"
              onClick={() => {
                setMenuOpen(false);
                props.onAskDelete?.(task);
              }}
            >
              <Icon name="trash" />
              <span>Delete task</span>
            </button>
          )}
        </div>
      </Popover>
    </div>
  );
}

function BoardCardMeta(props: {
  task: Task;
  due: CivilDay | undefined;
  today: CivilDay;
  timeZone: string;
  project: Project | undefined;
  labels: readonly Label[];
  subtasksDone: number;
  subtasksTotal: number;
  showProjectBadge: boolean;
}) {
  const { task, due } = props;
  const dueTier =
    due === undefined
      ? undefined
      : dueDateTier(due, props.today, task.completed);
  const dueTime =
    task.due_datetime === undefined || task.due_datetime === ""
      ? ""
      : formatDueTime(task.due_datetime, props.timeZone);
  const commentCount = task.comments?.length ?? 0;
  const deadline = task.deadline ?? "";

  return (
    <div className="board-card-meta">
      {due !== undefined && dueTier !== undefined ? (
        <span className={`due due-${dueTier}`} data-due-tier={dueTier}>
          <Icon name="calendar" />
          <time dateTime={due}>
            {dueLabel(due, props.today)}
            {dueTime === "" ? "" : ` ${dueTime}`}
          </time>
        </span>
      ) : null}
      <TaskSecondaryMeta
        isRecurring={task.is_recurring}
        deadline={deadline}
        subtasksDone={props.subtasksDone}
        subtasksTotal={props.subtasksTotal}
        commentCount={commentCount}
        labels={props.labels}
      />
      {props.showProjectBadge && props.project !== undefined ? (
        <span className="board-card-project">
          <span
            className="task-project-hash"
            style={{ color: swatchColor(props.project.color) }}
            aria-hidden="true"
          >
            <Icon name={props.project.is_inbox ? "tray" : "hash"} />
          </span>
          <span>{props.project.name}</span>
        </span>
      ) : null}
    </div>
  );
}

export function WorkspaceBoardCard(props: {
  task: Task;
  columnId: string;
  columns: readonly BoardColumnInfo[];
  columnTasks: readonly Task[];
  position: number;
  project: Project | undefined;
  labels: readonly Label[];
  subtasksDone: number;
  subtasksTotal: number;
  showProjectBadge: boolean;
  canWrite: boolean;
  canReorder: boolean;
  today: CivilDay;
  timeZone: string;
  taskHref?: ((task: Task) => string) | undefined;
  onOpenTask: (task: Task) => void;
  onToggle: (task: Task) => void;
  onMoveToColumn: (task: Task, columnId: string) => void;
  onCommand: CommandHandler;
  onAskDelete?: ((task: Task) => void) | undefined;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { task } = props;
  const due = effectiveCivilDay(task, props.timeZone);
  const preview = stripMarkdown(task.description);
  const priorityLabel = priorityName(task.priority);
  const checkboxLabel =
    priorityLabel === null
      ? `Complete ${task.title}`
      : `Complete ${task.title}, ${priorityLabel}`;

  return (
    <li
      className="board-card"
      data-priority={task.priority}
      data-completed={task.completed ? "true" : "false"}
      draggable={props.canWrite}
      onDragStart={(event) => {
        props.onDragStart();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", task.id);
      }}
      onDragEnd={props.onDragEnd}
    >
      <div className="board-card-top">
        <label className="complete complete-sm">
          <input
            type="checkbox"
            checked={task.completed}
            disabled={!props.canWrite}
            aria-label={checkboxLabel}
            onChange={() => {
              props.onToggle(task);
            }}
          />
          <span className="visually-hidden">{checkboxLabel}</span>
        </label>

        <WorkspaceLink
          className="board-card-link"
          href={props.taskHref?.(task)}
          taskId={task.id}
          onActivate={() => {
            props.onOpenTask(task);
          }}
        >
          <span className="board-card-title">{task.title}</span>
          {preview === "" ? null : (
            <span className="board-card-desc">{preview}</span>
          )}
        </WorkspaceLink>

        {props.canWrite ? (
          <BoardCardActions
            task={task}
            due={due}
            columnId={props.columnId}
            columns={props.columns}
            columnTasks={props.columnTasks}
            position={props.position}
            canReorder={props.canReorder}
            today={props.today}
            timeZone={props.timeZone}
            onMoveToColumn={props.onMoveToColumn}
            onCommand={props.onCommand}
            onAskDelete={props.onAskDelete}
          />
        ) : null}
      </div>

      <BoardCardMeta
        task={task}
        due={due}
        today={props.today}
        timeZone={props.timeZone}
        project={props.project}
        labels={props.labels}
        subtasksDone={props.subtasksDone}
        subtasksTotal={props.subtasksTotal}
        showProjectBadge={props.showProjectBadge}
      />
    </li>
  );
}
