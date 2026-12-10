import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  useDndContext,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useId, useMemo, useState } from "react";
import { useListSearch } from "#client/routes/navigation.tsx";
import { RouterLink } from "@shepherdjerred/console-client";
import { GripVertical, ThumbsUp } from "lucide-react";
import type { BootstrapData, Issue } from "#client/data/api.ts";
import { effortLabels } from "#client/data/issue-changes.ts";
import { moveIssue } from "#client/data/mutations.ts";
import {
  Chip,
  IconButton,
  State,
  StatusGlyph,
  type PickerOption,
  type Severity,
} from "@shepherdjerred/console-ui";
import {
  effortOptions,
  priorityOptions,
  stateOptions,
} from "#client/controls/property-options.tsx";
import {
  RowAssignee,
  RowEffort,
  RowLabels,
  RowPriority,
  RowStatus,
} from "#client/controls/row-controls.tsx";
import { useSelection } from "#client/controls/selection.ts";
import { pickDue } from "#client/controls/issue-actions.ts";
import { RowDue } from "#client/due/due-chip.tsx";
import { SubIssueBadge } from "#client/hierarchy/progress.tsx";
import { StateIcon } from "#client/ui/icons.tsx";
import { Avatar, Priority, Swatch } from "#client/ui/ui.tsx";
import { feedback } from "#client/feedback/index.ts";
import { useMotionDisabled } from "#client/feedback/motion.ts";
import { useShell } from "#client/shell/shell-context.ts";
import { isPlainClick } from "#client/shell/route.ts";
import { useFreshRows } from "#client/live/remote-activity.ts";
import {
  BoardKeyboardSensor,
  boardCollision,
  boardKeyboardCoordinates,
  settleInto,
} from "#client/board/keyboard-sensor.ts";
import {
  compareIssuesBySort,
  readDisplay,
  type RowProperty,
} from "#client/views/display-options.ts";

type CardOptions = {
  states: readonly PickerOption[];
  hidden: ReadonlySet<RowProperty>;
  disabled: boolean;
  manualOrder: boolean;
};

function Card({ issue, options }: { issue: Issue; options: CardOptions }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: issue.id, data: { stateId: issue.state.id } });
  const { current, setCurrent, openPeek, selectionScope } = useShell();
  const fresh = useFreshRows().has(issue.identifier);
  const selected = useSelection(selectionScope).ids.has(issue.identifier);
  // While a pointer carries the card, the slot it left cannot be clicked or
  // selected; a keyboard drag keeps focus on its handle.
  const { activatorEvent } = useDndContext();
  const lifted = isDragging && !(activatorEvent instanceof KeyboardEvent);
  const titleId = useId();
  const focus = () => {
    setCurrent(issue.identifier);
  };
  const { hidden, disabled } = options;
  return (
    <article
      ref={setNodeRef}
      aria-labelledby={titleId}
      data-row-issue={issue.identifier}
      data-selected={selected}
      data-dragging={isDragging ? "" : undefined}
      inert={lifted}
      className="board-card"
      data-fresh={fresh ? "" : undefined}
      style={{
        transform:
          transform === null
            ? undefined
            : `translate3d(${String(transform.x)}px,${String(transform.y)}px,0)`,
        transition,
      }}
    >
      <div className="card-top">
        <RowStatus
          issue={issue}
          options={options.states}
          disabled={disabled}
          onFocus={focus}
        />
        <span className="identifier">{issue.identifier}</span>
        {issue.parent !== null && (
          <span className="row-parent" title={issue.parent.title}>
            <span className="sr-only">sub-issue of </span>
            {issue.parent.identifier}
          </span>
        )}
        <span className="spacer" />
        <IconButton
          icon={GripVertical}
          label={`Move ${issue.identifier}`}
          className="drag-handle"
          {...attributes}
          {...listeners}
        />
      </div>
      <RouterLink
        id={titleId}
        className="card-title"
        href={`/issues/${issue.identifier}`}
        data-issue-row={issue.identifier}
        aria-current={current === issue.identifier ? "true" : undefined}
        onFocus={() => {
          setCurrent(issue.identifier);
        }}
        onClick={(event) => {
          if (isPlainClick(event)) {
            event.preventDefault();
            openPeek(issue.identifier);
          }
        }}
      >
        {issue.title}
      </RouterLink>
      {!hidden.has("labels") && (
        <div className="card-labels">
          <RowLabels
            issue={issue}
            disabled={disabled}
            onFocus={focus}
            limit={6}
          />
        </div>
      )}
      <div className="card-bottom">
        <RowPriority
          issue={issue}
          options={priorityOptions}
          disabled={disabled}
          onFocus={focus}
        />
        {!hidden.has("effort") && issue.effort !== null && (
          <RowEffort
            issue={issue}
            options={effortOptions}
            disabled={disabled}
            onFocus={focus}
          />
        )}
        {!hidden.has("project") && issue.project !== null && (
          <span className="card-meta">{issue.project.name}</span>
        )}
        {!hidden.has("due") && (
          <RowDue
            issue={issue}
            disabled={disabled}
            onFocus={focus}
            open={(anchor) => {
              pickDue([issue.identifier], anchor);
            }}
          />
        )}
        <SubIssueBadge
          done={issue.completedChildCount}
          total={issue.childCount}
        />
        <span className="spacer" />
        {issue.voteCount > 0 && (
          <span className="card-meta">
            <ThumbsUp size={12} aria-hidden="true" />
            {issue.voteCount}
            <span className="sr-only"> votes</span>
          </span>
        )}
        {!hidden.has("assignee") && (
          <RowAssignee issue={issue} disabled={disabled} onFocus={focus} />
        )}
      </div>
    </article>
  );
}

/**
 * The card as it is carried: a still picture of it, with nothing to focus or
 * press, so the page keeps exactly one of each control.
 */
function LiftedCard({
  issue,
  hidden,
}: {
  issue: Issue;
  hidden: ReadonlySet<RowProperty>;
}) {
  return (
    <div className="lifted-card" data-lifted-card="" aria-hidden="true">
      <div className="card-top">
        <span className="option-icon">
          <StateIcon type={issue.state.type} color={issue.state.color} />
        </span>
        <span className="identifier">{issue.identifier}</span>
        <span className="spacer" />
        <span className="ui-icon-btn drag-handle">
          <GripVertical aria-hidden="true" />
        </span>
      </div>
      <span className="card-title">{issue.title}</span>
      {!hidden.has("labels") && issue.labels.length > 0 && (
        <div className="card-labels">
          <span className="row-labels">
            {issue.labels.slice(0, 6).map((label) => (
              <Chip key={label.id}>
                <Swatch color={label.color} />
                <span className="ui-truncate">{label.name}</span>
              </Chip>
            ))}
          </span>
        </div>
      )}
      <div className="card-bottom">
        <Priority value={issue.priority} compact />
        {!hidden.has("effort") && issue.effort !== null && (
          <span className="effort-pill">{effortLabels[issue.effort]}</span>
        )}
        {!hidden.has("project") && issue.project !== null && (
          <span className="card-meta">{issue.project.name}</span>
        )}
        <span className="spacer" />
        {!hidden.has("assignee") &&
          (issue.assignee === null ? (
            <span className="unassigned" />
          ) : (
            <Avatar actor={issue.assignee} decorative />
          ))}
      </div>
    </div>
  );
}

/**
 * A workflow state has no severity; its column heading borrows the nearest
 * one for the glyph's slot, while Tracker's own ring keeps the state colour.
 */
function stateSeverity(type: BootstrapData["states"][number]["type"]) {
  const severities: Partial<Record<typeof type, Severity>> = {
    completed: "ok",
    canceled: "unknown",
  };
  return severities[type] ?? "info";
}

function Column({
  state,
  items,
  options,
}: {
  state: BootstrapData["states"][number];
  items: Issue[];
  options: CardOptions;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: state.id,
    data: { stateId: state.id, column: true },
  });
  return (
    <section
      ref={setNodeRef}
      className="board-column"
      data-over={isOver ? "" : undefined}
      aria-label={state.name}
    >
      <h2 className="board-column-head">
        <StatusGlyph
          severity={stateSeverity(state.type)}
          icon={<StateIcon type={state.type} color={state.color} />}
          label={state.name}
        />
        <span className="ui-count">{items.length}</span>
      </h2>
      <SortableContext
        items={items.map(({ id }) => id)}
        strategy={
          options.manualOrder ? verticalListSortingStrategy : () => null
        }
      >
        {items.map((issue) => (
          <Card issue={issue} key={issue.id} options={options} />
        ))}
      </SortableContext>
      {items.length === 0 && <State kind="empty">No issues</State>}
    </section>
  );
}

export function Board({
  items,
  states,
}: {
  items: Issue[];
  states: BootstrapData["states"];
}) {
  const { bootstrap } = useShell();
  const display = readDisplay(useListSearch());
  const { hidden } = display;
  const statusChoices = useMemo(
    () =>
      stateOptions(
        [...states].sort(
          (a, b) => a.position - b.position || a.id.localeCompare(b.id),
        ),
      ),
    [states],
  );
  const options: CardOptions = {
    states: statusChoices,
    hidden,
    disabled: !bootstrap.writesEnabled,
    manualOrder: display.boardSort === "board",
  };
  const motionOff = useMotionDisabled();
  const [carried, setCarried] = useState<string>();
  const carriedIssue = items.find(({ id }) => id === carried);
  const dropAnimation = useMemo(
    () => settleInto((id) => items.find((item) => item.id === id)?.identifier),
    [items],
  );
  function lifted(event: DragStartEvent) {
    setCarried(String(event.active.id));
    feedback("pickup");
  }
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    }),
    useSensor(BoardKeyboardSensor, {
      coordinateGetter: boardKeyboardCoordinates,
    }),
  );
  // A drop moves the card in the cache at once; moves of one card are saved
  // in order, so the board never has to wait for the previous one.
  function dropped(event: DragEndEvent) {
    setCarried(undefined);
    const { active, over } = event;
    if (over === null || active.id === over.id) return;
    const issue = items.find(({ id }) => id === active.id);
    const target = items.find(({ id }) => id === over.id);
    const state = states.find(({ id }) => id === (target?.state.id ?? over.id));
    if (issue === undefined || state === undefined) return;
    const column = items
      .filter((item) => item.state.id === state.id && item.id !== issue.id)
      .sort((a, b) => a.boardOrder - b.boardOrder || a.id.localeCompare(b.id));
    if (display.boardSort !== "board") {
      if (issue.state.id === state.id) return;
      const tail = column.at(-1);
      feedback("drop");
      void moveIssue(issue.identifier, {
        stateId: state.id,
        boardOrder: (tail?.boardOrder ?? 1024) + 1024,
        ...(tail === undefined ? {} : { beforeId: tail.id }),
      });
      return;
    }
    const index =
      target === undefined
        ? column.length
        : column.findIndex(({ id }) => id === target.id);
    const before = column[index - 1];
    const after = column[index];
    feedback("drop");
    void moveIssue(issue.identifier, {
      stateId: state.id,
      boardOrder:
        before === undefined
          ? (after?.boardOrder ?? 2048) - 1024
          : after === undefined
            ? before.boardOrder + 1024
            : (before.boardOrder + after.boardOrder) / 2,
      ...(before === undefined ? {} : { beforeId: before.id }),
      ...(after === undefined ? {} : { afterId: after.id }),
    });
  }
  return (
    <DndContext
      sensors={sensors}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) =>
            `Picked up ${items.find((item) => item.id === active.id)?.identifier ?? String(active.id)}`,
          onDragOver: ({ over }) =>
            over === null
              ? "Outside board"
              : `Dragging over ${states.find((state) => state.id === over.data.current?.["stateId"])?.name ?? "board"}`,
          onDragEnd: () => "Saving board position",
          onDragCancel: () => "Move canceled",
        },
      }}
      autoScroll={{ threshold: { x: 0.05, y: 0.05 }, acceleration: 5 }}
      collisionDetection={boardCollision}
      onDragStart={lifted}
      onDragEnd={dropped}
      onDragCancel={() => {
        setCarried(undefined);
      }}
    >
      <div className="board" role="group" aria-label="Board">
        {states.map((state) => (
          <Column
            key={state.id}
            state={state}
            options={options}
            items={items
              .filter((item) => item.state.id === state.id)
              .sort((a, b) =>
                compareIssuesBySort(
                  a,
                  b,
                  display.boardSort,
                  display.boardSortDir,
                ),
              )}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={motionOff ? null : dropAnimation}>
        {carriedIssue === undefined ? null : (
          <LiftedCard issue={carriedIssue} hidden={hidden} />
        )}
      </DragOverlay>
    </DndContext>
  );
}
