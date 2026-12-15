import type { Label, Project, Task } from "@shepherdjerred/facet-protocol";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import type { CivilDay } from "#workspace/civil-day.ts";
import {
  reorderTasks,
  type CommandHandler,
} from "#workspace/workspace-commands.ts";
import {
  sortTasks,
  type Destination,
  type TaskGroup,
  type WorkspaceView,
} from "#workspace/workspace.ts";
import { EmptyState } from "./empty-state.tsx";
import { Icon } from "./icons.tsx";
import { BulkActionBar } from "./tasks/bulk-action-bar.tsx";
import { CompletedLog } from "./tasks/completed-log.tsx";
import { useCompletionChoreography } from "./tasks/task-list-completion.ts";
import {
  focusTaskTarget,
  nextFocusAfterRemovingRows,
  readTaskFocusTarget,
  type TaskFocusTarget,
} from "./tasks/task-list-focus.ts";
import {
  TaskListGroupSection,
  type DropTargetState,
} from "./tasks/task-list-group.tsx";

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

function groupSubtasksByParent(tasks: readonly Task[]): Map<string, Task[]> {
  const map = new Map<string, Task[]>();
  for (const task of tasks) {
    if (
      !task.is_deleted &&
      task.parent_id !== undefined &&
      task.parent_id !== ""
    ) {
      const list = map.get(task.parent_id) ?? [];
      list.push(task);
      map.set(task.parent_id, list);
    }
  }
  for (const list of map.values()) list.sort(sortTasks);
  return map;
}

export function TaskList(props: {
  view: WorkspaceView;
  tasks: Task[];
  data?: WorkspaceData | undefined;
  destination?: Destination | undefined;
  projects?: readonly Project[];
  labels?: readonly Label[];
  selectedId?: string | undefined;
  canWrite?: boolean | undefined;
  canReorder?: boolean | undefined;
  timeZone: string;
  today: CivilDay;
  headingRef?: RefObject<HTMLHeadingElement | null> | undefined;
  taskHref?: ((task: Task) => string) | undefined;
  groupActions?: ((group: TaskGroup) => ReactNode) | undefined;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
  onCommand?: CommandHandler | undefined;
  onAskDelete?: ((task: Task) => void) | undefined;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [multiSelected, setMultiSelected] = useState<string[]>([]);
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  const dragStateRef = useRef<{ groupId: string; fromIndex: number } | null>(
    null,
  );
  const [dropTarget, setDropTarget] = useState<DropTargetState>(null);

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

  const activeMultiSelected = useMemo(
    () => multiSelected.filter((id) => renderedIds.includes(id)),
    [multiSelected, renderedIds],
  );

  useEffect(() => {
    if (activeMultiSelected.length === 0) return;
    function onKey(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        setMultiSelected([]);
        setLastSelected(null);
      }
    }
    globalThis.addEventListener("keydown", onKey);
    return () => {
      globalThis.removeEventListener("keydown", onKey);
    };
  }, [activeMultiSelected.length]);

  const isCompletedView =
    props.destination?.kind === "section" &&
    props.destination.section === "completed";
  if (isCompletedView) {
    return (
      <CompletedLog
        tasks={props.view.groups[0]?.tasks ?? []}
        projects={props.projects ?? []}
        today={props.today}
        timeZone={props.timeZone}
        selectedId={props.selectedId}
        canWrite={props.canWrite ?? true}
        taskHref={props.taskHref}
        onToggle={props.onToggle}
        onOpen={props.onOpen}
      />
    );
  }

  const projectById = new Map(
    props.projects?.map((project) => [project.id, project]),
  );
  const labelById = new Map(props.labels?.map((label) => [label.id, label]));
  const subtasksByParent = groupSubtasksByParent(props.tasks);
  const liveGroupById = new Map(
    props.view.groups.map((group) => [group.id, group]),
  );
  const allEmpty = displayedGroups.every((group) => group.items.length === 0);
  const canWrite = props.canWrite ?? true;
  const canReorder =
    (props.canReorder ?? false) && props.onCommand !== undefined;

  function handleSelectClick(task: Task, event: MouseEvent): boolean {
    if (!canWrite || props.onCommand === undefined) return false;
    if (lastSelected !== null && event.shiftKey) {
      const start = renderedIds.indexOf(lastSelected);
      const end = renderedIds.indexOf(task.id);
      if (start !== -1 && end !== -1) {
        const [from, to] = start <= end ? [start, end] : [end, start];
        const range = renderedIds.slice(from, to + 1);
        setMultiSelected((current) => [...new Set([...current, ...range])]);
        return true;
      }
    }
    setMultiSelected((current) =>
      current.includes(task.id)
        ? current.filter((id) => id !== task.id)
        : [...current, task.id],
    );
    setLastSelected(task.id);
    return true;
  }

  function handleDragOverRow(
    groupId: string,
    index: number,
    event: DragEvent<HTMLLIElement>,
  ): void {
    if (!canReorder || dragStateRef.current?.groupId !== groupId) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const edge =
      event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    setDropTarget({ groupId, index, edge });
  }

  function handleDropRow(
    groupId: string,
    tasksInGroup: readonly Task[],
    index: number,
    event: DragEvent<HTMLLIElement>,
  ): void {
    event.preventDefault();
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    const edge = dropTarget?.edge ?? "before";
    setDropTarget(null);
    if (
      drag === null ||
      drag.groupId !== groupId ||
      props.onCommand === undefined
    )
      return;
    let targetIndex = edge === "after" ? index + 1 : index;
    if (drag.fromIndex < targetIndex) targetIndex -= 1;
    const moved = reorderTasks(tasksInGroup, drag.fromIndex, targetIndex);
    if (moved.length > 0) {
      void props.onCommand(
        { type: "TaskMove", args: { tasks: moved } },
        { notice: "Reordered tasks" },
      );
    }
  }

  const selectedTaskObjects = props.tasks.filter((task) =>
    activeMultiSelected.includes(task.id),
  );

  return (
    <div
      id="tasks"
      ref={containerRef}
      onFocusCapture={(event) => {
        if (event.target instanceof Element) recordFocus(event.target);
      }}
    >
      {allEmpty ? <EmptyState title={props.view.title} /> : null}
      {displayedGroups.map((group, groupIndex) => {
        const liveGroup = liveGroupById.get(group.id);
        return (
          <TaskListGroupSection
            key={group.id}
            group={group}
            groupIndex={groupIndex}
            groupCount={displayedGroups.length}
            allEmpty={allEmpty}
            viewTitle={props.view.title}
            actions={
              liveGroup === undefined
                ? undefined
                : props.groupActions?.(liveGroup)
            }
            allTasks={props.tasks}
            projects={props.projects ?? []}
            projectById={projectById}
            labelById={labelById}
            subtasksByParent={subtasksByParent}
            showProjectBadge={props.destination?.kind !== "project"}
            selectedId={props.selectedId}
            multiSelected={activeMultiSelected}
            canWrite={canWrite}
            canReorder={canReorder}
            timeZone={props.timeZone}
            today={props.today}
            data={props.data}
            destination={props.destination}
            taskHref={props.taskHref}
            dropTarget={dropTarget}
            onToggleRow={handleToggle}
            onOpen={props.onOpen}
            onSelectClick={handleSelectClick}
            onCommand={props.onCommand}
            onAskDelete={props.onAskDelete}
            onDragStart={(groupId, itemIndex) => {
              dragStateRef.current = { groupId, fromIndex: itemIndex };
            }}
            onDragOver={handleDragOverRow}
            onDrop={handleDropRow}
            onDragEnd={() => {
              dragStateRef.current = null;
              setDropTarget(null);
            }}
          />
        );
      })}
      {canWrite && props.onCommand !== undefined ? (
        <BulkActionBar
          selectedTasks={selectedTaskObjects}
          allTasks={props.tasks}
          projects={props.projects ?? []}
          today={props.today}
          timeZone={props.timeZone}
          onCommand={props.onCommand}
          onClear={() => {
            setMultiSelected([]);
            setLastSelected(null);
          }}
        />
      ) : null}
    </div>
  );
}
