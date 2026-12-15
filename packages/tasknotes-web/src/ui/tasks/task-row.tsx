import type { Label, Project, Task } from "@shepherdjerred/facet-protocol";
import { useState, type DragEvent, type MouseEvent } from "react";
import { effectiveCivilDay, type CivilDay } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import { wallTimeForIso } from "#workspace/task-schedule.ts";
import {
  formatDueTime,
  stripMarkdown,
} from "#workspace/helpers/text-preview.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import { DatePickerPanel } from "#ui/date-picker-popover.tsx";
import { Icon } from "#ui/icons.tsx";
import { Popover } from "#ui/popover.tsx";
import { WorkspaceLink } from "#ui/sidebar-parts.tsx";
import type { CompletionPhase } from "./task-list-completion.ts";
import {
  InlineSubtasks,
  RowMoreMenu,
  TaskSecondaryMeta,
} from "./task-row-extras.tsx";
import {
  buildScheduleUpdate,
  dueDateTier,
  dueLabel,
  priorityName,
} from "./task-row-helpers.ts";

function DueBadge(props: {
  due: CivilDay;
  dueTime: string;
  today: CivilDay;
  completed: boolean;
}) {
  const tier = dueDateTier(props.due, props.today, props.completed);
  return (
    <span className={`due due-${tier}`} data-due-tier={tier}>
      <Icon name="calendar" />
      <time dateTime={props.due}>
        {dueLabel(props.due, props.today)}
        {props.dueTime === "" ? "" : ` ${props.dueTime}`}
      </time>
      {tier === "overdue" ? (
        <span className="visually-hidden">, overdue</span>
      ) : null}
    </span>
  );
}

function TaskRowMeta(props: {
  task: Task;
  due: CivilDay | undefined;
  dueIsInHeading: boolean;
  dueTimeText: string;
  today: CivilDay;
  doneSubtasks: number;
  totalSubtasks: number;
  labels: readonly Label[];
}) {
  const { task, due, dueIsInHeading, dueTimeText } = props;
  const commentCount = task.comments?.length ?? 0;
  const deadline = task.deadline ?? "";
  const showDueBadge = !dueIsInHeading && due !== undefined;
  const showTimeOnly = dueIsInHeading && dueTimeText !== "";
  if (
    !showDueBadge &&
    !showTimeOnly &&
    deadline === "" &&
    commentCount === 0 &&
    !task.is_recurring &&
    props.totalSubtasks === 0 &&
    props.labels.length === 0
  ) {
    return null;
  }

  return (
    <span className="task-meta">
      {showDueBadge ? (
        <DueBadge
          due={due}
          dueTime={dueTimeText}
          today={props.today}
          completed={task.completed}
        />
      ) : showTimeOnly ? (
        <span className="task-meta-item due due-today">
          <Icon name="clock" />
          <span>{dueTimeText}</span>
        </span>
      ) : null}
      <TaskSecondaryMeta
        isRecurring={task.is_recurring}
        deadline={deadline}
        subtasksDone={props.doneSubtasks}
        subtasksTotal={props.totalSubtasks}
        commentCount={commentCount}
        labels={props.labels}
      />
    </span>
  );
}

function TaskRowActions(props: {
  task: Task;
  allTasks: readonly Task[];
  projects: readonly Project[];
  due: CivilDay | undefined;
  today: CivilDay;
  timeZone: string;
  onOpen: (task: Task) => void;
  onToggle: () => void;
  onCommand?: CommandHandler | undefined;
  onAskDelete?: ((task: Task) => void) | undefined;
}) {
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const { task } = props;
  const dueTime =
    task.due_datetime === undefined || task.due_datetime === ""
      ? ""
      : wallTimeForIso(task.due_datetime, props.timeZone);

  return (
    <div
      className={`task-hover-actions${scheduleOpen || moreOpen ? " is-pinned" : ""}`}
    >
      <button
        type="button"
        className="row-action-btn"
        aria-label={`Edit ${task.title}`}
        title="Edit"
        onClick={() => {
          props.onOpen(task);
        }}
      >
        <Icon name="edit" />
      </button>
      {props.onCommand === undefined ? null : (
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
              aria-expanded={scheduleOpen}
              title="Schedule"
              onClick={() => {
                setMoreOpen(false);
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
            recurrenceRule={task.recurrence_rule ?? ""}
            recurrenceBasis={task.recurrence_basis}
            showTime
            showRepeat
            onSelect={(result) => {
              void props.onCommand?.(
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
      )}
      {props.onCommand === undefined ? null : (
        <Popover
          open={moreOpen}
          onClose={() => {
            setMoreOpen(false);
          }}
          label={`More actions for ${task.title}`}
          trigger={
            <button
              type="button"
              className="row-action-btn"
              aria-label={`More actions for ${task.title}`}
              aria-expanded={moreOpen}
              title="More"
              onClick={() => {
                setScheduleOpen(false);
                setMoreOpen((open) => !open);
              }}
            >
              <Icon name="more" />
            </button>
          }
        >
          <RowMoreMenu
            task={task}
            projects={props.projects}
            allTasks={props.allTasks}
            onCommand={props.onCommand}
            onToggle={props.onToggle}
            onAskDelete={props.onAskDelete}
            onClose={() => {
              setMoreOpen(false);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function TaskRowGutter(props: {
  task: Task;
  totalSubtasks: number;
  expanded: boolean;
  checked: boolean;
  canWrite: boolean;
  checkboxLabel: string;
  onToggleExpand: () => void;
  onToggle: () => void;
}) {
  return (
    <div className="task-gutter">
      {props.totalSubtasks > 0 ? (
        <button
          type="button"
          className={`subtask-expand${props.expanded ? " is-open" : ""}`}
          aria-expanded={props.expanded}
          aria-label={
            props.expanded
              ? `Collapse subtasks for ${props.task.title}`
              : `Expand subtasks for ${props.task.title}`
          }
          onClick={props.onToggleExpand}
        >
          <Icon name="chevron-right" />
        </button>
      ) : null}
      <label className="complete">
        <input
          type="checkbox"
          checked={props.checked}
          disabled={!props.canWrite}
          data-task-complete={props.task.id}
          aria-label={props.checkboxLabel}
          onChange={props.onToggle}
        />
        <span className="visually-hidden">{props.checkboxLabel}</span>
      </label>
    </div>
  );
}

function TaskProjectBadge(props: { project: Project | undefined }) {
  if (props.project === undefined) return null;
  return (
    <span className="task-project-right">
      <span className="task-project-name">{props.project.name}</span>
      <span
        className="task-project-hash"
        style={{ color: swatchColor(props.project.color) }}
        aria-hidden="true"
      >
        <Icon name={props.project.is_inbox ? "tray" : "hash"} />
      </span>
    </span>
  );
}

export function TaskRow(props: {
  task: Task;
  allTasks: readonly Task[];
  subtasks: readonly Task[];
  project: Project | undefined;
  projects: readonly Project[];
  labels: readonly Label[];
  showProjectBadge: boolean;
  viewTitle: string;
  isOverdueGroup: boolean;
  selected: boolean;
  multiSelected: boolean;
  canWrite: boolean;
  canReorder: boolean;
  timeZone: string;
  today: CivilDay;
  taskHref: string | undefined;
  completingPhase: CompletionPhase | undefined;
  dropIndicator: "before" | "after" | null;
  onToggle: () => void;
  onOpen: (task: Task) => void;
  onSelectClick: (task: Task, event: MouseEvent) => boolean;
  onCommand?: CommandHandler | undefined;
  onAskDelete?: ((task: Task) => void) | undefined;
  onDragStart?: (() => void) | undefined;
  onDragOver?: ((event: DragEvent<HTMLLIElement>) => void) | undefined;
  onDrop?: ((event: DragEvent<HTMLLIElement>) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const due = effectiveCivilDay(props.task, props.timeZone);
  const dueIsInHeading =
    (!props.isOverdueGroup && props.viewTitle === "Upcoming") ||
    (props.viewTitle === "Today" && due === props.today);
  const dueTimeText =
    props.task.due_datetime === undefined || props.task.due_datetime === ""
      ? ""
      : formatDueTime(props.task.due_datetime, props.timeZone);
  const checked = props.task.completed || props.completingPhase !== undefined;
  const action = props.task.completed ? "Reopen" : "Complete";
  const priorityLabel = priorityName(props.task.priority);
  const checkboxLabel =
    priorityLabel === null
      ? `${action} ${props.task.title}`
      : `${action} ${props.task.title}, ${priorityLabel}`;
  const preview = stripMarkdown(props.task.description);
  const doneSubtasks = props.subtasks.filter((item) => item.completed).length;
  const totalSubtasks = props.subtasks.length;
  const projectBadge = props.showProjectBadge ? props.project : undefined;

  const rowClasses = [
    "task",
    props.selected ? "is-selected" : "",
    props.multiSelected ? "is-multi-selected" : "",
    props.dropIndicator === null ? "" : `drop-${props.dropIndicator}`,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li
      className={rowClasses}
      data-priority={props.task.priority}
      data-completed={checked ? "true" : "false"}
      data-completing={props.completingPhase}
      data-task-id={props.task.id}
      draggable={props.canWrite && props.canReorder}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnd={props.onDragEnd}
      onClick={(event) => {
        if (
          (event.metaKey || event.ctrlKey || event.shiftKey) &&
          props.onSelectClick(props.task, event)
        ) {
          event.preventDefault();
        }
      }}
    >
      <div className="task-row-content">
        <TaskRowGutter
          task={props.task}
          totalSubtasks={totalSubtasks}
          expanded={expanded}
          checked={checked}
          canWrite={props.canWrite}
          checkboxLabel={checkboxLabel}
          onToggleExpand={() => {
            setExpanded((current) => !current);
          }}
          onToggle={props.onToggle}
        />

        <div className="task-main">
          <WorkspaceLink
            className="task-open"
            current={props.selected}
            href={props.taskHref}
            taskId={props.task.id}
            onActivate={() => {
              props.onOpen(props.task);
            }}
          >
            <span className="task-line">
              <span className="task-title">{props.task.title}</span>
              {priorityLabel === null ? null : (
                <span className="priority-label">{priorityLabel}</span>
              )}
            </span>
            {preview === "" ? null : (
              <span className="task-description">{preview}</span>
            )}
            <TaskRowMeta
              task={props.task}
              due={due}
              dueIsInHeading={dueIsInHeading}
              dueTimeText={dueTimeText}
              today={props.today}
              doneSubtasks={doneSubtasks}
              totalSubtasks={totalSubtasks}
              labels={props.labels}
            />
          </WorkspaceLink>

          <div className="task-trailing">
            {props.canWrite ? (
              <TaskRowActions
                task={props.task}
                allTasks={props.allTasks}
                projects={props.projects}
                due={due}
                today={props.today}
                timeZone={props.timeZone}
                onOpen={props.onOpen}
                onToggle={props.onToggle}
                onCommand={props.onCommand}
                onAskDelete={props.onAskDelete}
              />
            ) : null}
            <TaskProjectBadge project={projectBadge} />
          </div>
        </div>
      </div>

      {expanded && totalSubtasks > 0 ? (
        <InlineSubtasks
          parent={props.task}
          subtasks={props.subtasks}
          canWrite={props.canWrite}
          onOpen={props.onOpen}
          onCommand={props.onCommand}
        />
      ) : null}
    </li>
  );
}
