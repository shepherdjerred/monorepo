import {
  Priority,
  type Label,
  type Project,
  type Task,
} from "@shepherdjerred/facet-protocol";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  addDays,
  compareCivilDays,
  effectiveCivilDay,
  formatMonthDay,
  type CivilDay,
} from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import type { TaskGroup, WorkspaceView } from "#workspace/workspace.ts";
import { Icon } from "./icons.tsx";
import { WorkspaceLink } from "./sidebar.tsx";
import {
  useCompletionChoreography,
  type CompletionPhase,
} from "./task-list-completion.ts";
import {
  focusTaskTarget,
  nextFocusAfterRemovingRows,
  readTaskFocusTarget,
  type TaskFocusTarget,
} from "./task-list-focus.ts";

export type DueDateTier =
  | "overdue"
  | "today"
  | "tomorrow"
  | "this-week"
  | "later";

export function dueDateTier(
  due: CivilDay,
  today: CivilDay,
  completed: boolean,
): DueDateTier {
  if (completed) return "later";
  if (compareCivilDays(due, today) < 0) return "overdue";
  if (due === today) return "today";
  if (due === addDays(today, 1)) return "tomorrow";
  if (compareCivilDays(due, addDays(today, 7)) <= 0) return "this-week";
  return "later";
}

export function QuickAdd(props: {
  onAdd: (title: string) => void;
  onCapture?: (() => void) | undefined;
}) {
  const [title, setTitle] = useState("");
  const labelId = useId();
  if (props.onCapture !== undefined) {
    return (
      <button className="inline-add" type="button" onClick={props.onCapture}>
        <Icon name="plus" /> Add task
      </button>
    );
  }
  return (
    <form
      className="quick-add"
      aria-labelledby={labelId}
      onSubmit={(event) => {
        event.preventDefault();
        const next = title.trim();
        if (next === "") return;
        props.onAdd(next);
        setTitle("");
      }}
    >
      <Icon name="plus" />
      <label id={labelId} className="visually-hidden" htmlFor="quick-add-field">
        New task
      </label>
      <input
        id="quick-add-field"
        name="title"
        type="text"
        required
        enterKeyHint="done"
        autoComplete="off"
        placeholder="Add a task…"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
        }}
      />
      {title.trim() === "" ? null : (
        <button className="primary" type="submit">
          Add
        </button>
      )}
    </form>
  );
}

function dueLabel(due: CivilDay, today: CivilDay): string {
  if (due === today) return "Today";
  if (due === addDays(today, 1)) return "Tomorrow";
  return due === addDays(today, -1) ? "Yesterday" : formatMonthDay(due);
}

function DueBadge(props: {
  due: CivilDay;
  today: CivilDay;
  completed: boolean;
}) {
  const tier = dueDateTier(props.due, props.today, props.completed);
  return (
    <span className={`due due-${tier}`} data-due-tier={tier}>
      <Icon name="calendar" />
      <time dateTime={props.due}>{dueLabel(props.due, props.today)}</time>
      {tier === "overdue" ? (
        <span className="visually-hidden">, overdue</span>
      ) : null}
    </span>
  );
}

function TaskMeta(props: {
  task: Task;
  project: Project | undefined;
  labels: readonly Label[];
  childrenCount: number;
  due: CivilDay | undefined;
  today: CivilDay;
}) {
  const project = props.project?.is_inbox === true ? undefined : props.project;
  if (
    project === undefined &&
    props.due === undefined &&
    props.childrenCount === 0 &&
    props.labels.length === 0 &&
    !props.task.is_recurring
  )
    return null;

  return (
    <span className="task-meta">
      {props.due === undefined ? null : (
        <DueBadge
          due={props.due}
          today={props.today}
          completed={props.task.completed}
        />
      )}
      {props.task.is_recurring ? (
        <span className="task-meta-item">
          <Icon name="repeat" />
          <span className="visually-hidden">Recurring</span>
        </span>
      ) : null}
      {props.childrenCount === 0 ? null : (
        <span className="task-meta-item">
          <Icon name="subtasks" />
          {props.childrenCount}{" "}
          {props.childrenCount === 1 ? "subtask" : "subtasks"}
        </span>
      )}
      {props.labels.map((label) => (
        <span key={label.id} className="task-meta-item task-label">
          <Icon name="tag" />
          {label.name}
        </span>
      ))}
      {project === undefined ? null : (
        <span className="task-meta-item task-project">
          <span
            className="swatch"
            style={{ backgroundColor: swatchColor(project.color) }}
          />
          {project.name}
        </span>
      )}
    </span>
  );
}

function priorityName(priority: Priority): string | null {
  return priority === Priority.P4 ? null : `Priority ${priority.slice(1)}`;
}

function TaskRow(props: {
  task: Task;
  project: Project | undefined;
  labels: readonly Label[];
  childrenCount: number;
  viewTitle: string;
  selected: boolean;
  canWrite: boolean;
  timeZone: string;
  today: CivilDay;
  taskHref: string | undefined;
  completingPhase: CompletionPhase | undefined;
  onToggle: () => void;
  onOpen: (task: Task) => void;
}) {
  const due = effectiveCivilDay(props.task, props.timeZone);
  const dueIsInHeading =
    props.viewTitle === "Upcoming" ||
    (props.viewTitle === "Today" && due === props.today);
  const checked = props.task.completed || props.completingPhase !== undefined;
  const action = props.task.completed ? "Reopen" : "Complete";
  const priorityLabel = priorityName(props.task.priority);
  const checkboxLabel =
    priorityLabel === null
      ? `${action} ${props.task.title}`
      : `${action} ${props.task.title}, ${priorityLabel}`;

  return (
    <li
      className={props.selected ? "task is-selected" : "task"}
      data-priority={props.task.priority}
      data-completed={checked ? "true" : "false"}
      data-completing={props.completingPhase}
    >
      <div className="task-row-content">
        <label className="complete">
          <input
            type="checkbox"
            checked={checked}
            disabled={!props.canWrite}
            data-task-complete={props.task.id}
            aria-label={checkboxLabel}
            onChange={props.onToggle}
          />
          <span className="visually-hidden">{checkboxLabel}</span>
        </label>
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
          {props.task.description.trim() === "" ? null : (
            <span className="task-description">{props.task.description}</span>
          )}
          <TaskMeta
            task={props.task}
            project={props.project}
            labels={props.labels}
            childrenCount={props.childrenCount}
            due={dueIsInHeading ? undefined : due}
            today={props.today}
          />
          <span className="task-chevron">
            <Icon name="chevron-right" />
          </span>
        </WorkspaceLink>
      </div>
    </li>
  );
}

function emptyMessage(title: string): string {
  if (title === "Today") return "Nothing due today.";
  if (title === "Inbox") return "Inbox is clear.";
  if (title === "Completed") return "Nothing completed yet.";
  return title === "Upcoming"
    ? "No tasks scheduled in this period."
    : "No tasks in this view yet.";
}

function groupHeadingId(group: { civilDate?: string }): string | undefined {
  return group.civilDate === undefined ? undefined : `day-${group.civilDate}`;
}

function useTaskListFocusPreservation(
  containerRef: RefObject<HTMLDivElement | null>,
  renderedIds: readonly string[],
  headingRef: RefObject<HTMLHeadingElement | null> | undefined,
) {
  const lastFocusedRef = useRef<TaskFocusTarget | null>(null);
  const previousIdsRef = useRef<readonly string[]>(renderedIds);

  useEffect(() => {
    function handleFocusIn(event: FocusEvent): void {
      const container = containerRef.current;
      const target = event.target;
      if (
        container === null ||
        !(target instanceof Element) ||
        target === document.body
      ) {
        return;
      }
      if (!container.contains(target)) {
        lastFocusedRef.current = null;
      }
    }
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [containerRef]);

  useEffect(() => {
    const previousIds = previousIdsRef.current;
    previousIdsRef.current = renderedIds;
    const focused = lastFocusedRef.current;
    if (focused === null || focused.kind === "heading") return;
    if (
      !previousIds.includes(focused.taskId) ||
      renderedIds.includes(focused.taskId)
    ) {
      return;
    }
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const next = nextFocusAfterRemovingRows(focused, previousIds, renderedIds);
    const heading =
      headingRef?.current ??
      document.querySelector<HTMLElement>(".list-heading h1");
    focusTaskTarget(containerRef.current, next, heading);
    lastFocusedRef.current = next;
  }, [containerRef, headingRef, renderedIds]);

  return (element: Element | null) => {
    const target = readTaskFocusTarget(element);
    if (target !== null) lastFocusedRef.current = target;
  };
}

export function TaskList(props: {
  view: WorkspaceView;
  tasks: Task[];
  projects?: readonly Project[];
  labels?: readonly Label[];
  selectedId?: string | undefined;
  canWrite?: boolean | undefined;
  timeZone: string;
  today: CivilDay;
  headingRef?: RefObject<HTMLHeadingElement | null> | undefined;
  taskHref?: ((task: Task) => string) | undefined;
  groupActions?: ((group: TaskGroup) => ReactNode) | undefined;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { displayedGroups, handleToggle } = useCompletionChoreography(
    props.view,
    props.onToggle,
  );
  const renderedIds = useMemo(
    () =>
      displayedGroups.flatMap((group) =>
        group.items.map((item) => item.task.id),
      ),
    [displayedGroups],
  );
  const recordFocus = useTaskListFocusPreservation(
    containerRef,
    renderedIds,
    props.headingRef,
  );

  const projectById = new Map(
    props.projects?.map((project) => [project.id, project]),
  );
  const labelById = new Map(props.labels?.map((label) => [label.id, label]));
  const childCounts = new Map<string, number>();
  for (const task of props.tasks) {
    if (
      !task.is_deleted &&
      task.parent_id !== undefined &&
      task.parent_id !== ""
    ) {
      childCounts.set(
        task.parent_id,
        (childCounts.get(task.parent_id) ?? 0) + 1,
      );
    }
  }
  const liveGroupById = new Map(
    props.view.groups.map((group) => [group.id, group]),
  );
  const allEmpty = displayedGroups.every((group) => group.items.length === 0);
  return (
    <div
      id="tasks"
      ref={containerRef}
      onFocusCapture={(event) => {
        if (event.target instanceof Element) recordFocus(event.target);
      }}
    >
      {allEmpty ? (
        <div className="empty">
          <span className="empty-icon">
            <Icon name={props.view.title === "Inbox" ? "tray" : "check"} />
          </span>
          <p>{emptyMessage(props.view.title)}</p>
        </div>
      ) : null}
      {displayedGroups.map((group, groupIndex) => {
        const liveGroup = liveGroupById.get(group.id);
        const actions =
          liveGroup === undefined ? undefined : props.groupActions?.(liveGroup);
        const showTitle =
          group.title !== props.view.title &&
          (!allEmpty || actions !== undefined);
        return (
          <section
            key={group.id}
            className={group.overdue ? "group overdue" : "group"}
            id={showTitle ? undefined : groupHeadingId(group)}
          >
            {showTitle || actions !== undefined ? (
              <div className="group-heading">
                {showTitle ? (
                  <h2 id={groupHeadingId(group)}>{group.title}</h2>
                ) : null}
                {actions}
              </div>
            ) : null}
            {group.items.length === 0 ? null : (
              <ul className="tasks">
                {group.items.map((item, itemIndex) => (
                  <TaskRow
                    key={item.task.id}
                    task={item.task}
                    project={projectById.get(item.task.project_id)}
                    labels={item.task.label_ids.flatMap(
                      (id) => labelById.get(id) ?? [],
                    )}
                    childrenCount={childCounts.get(item.task.id) ?? 0}
                    viewTitle={props.view.title}
                    selected={props.selectedId === item.task.id}
                    canWrite={props.canWrite ?? true}
                    timeZone={props.timeZone}
                    today={props.today}
                    taskHref={props.taskHref?.(item.task)}
                    completingPhase={item.completingPhase}
                    onToggle={() => {
                      handleToggle(item.task, groupIndex, itemIndex);
                    }}
                    onOpen={props.onOpen}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
