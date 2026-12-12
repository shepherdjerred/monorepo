import type { Label, Project, Task } from "@shepherdjerred/facet-protocol";
import type { DragEvent, MouseEvent, ReactNode } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import type { CivilDay } from "#workspace/civil-day.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import type { Destination } from "#workspace/workspace.ts";
import { InlineAddTask } from "./inline-add-task.tsx";
import type { DisplayedTaskGroup } from "./task-list-completion.ts";
import { TaskRow } from "./task-row.tsx";

export type DropTargetState = {
  groupId: string;
  index: number;
  edge: "before" | "after";
} | null;

function groupHeadingId(group: { civilDate?: string }): string | undefined {
  return group.civilDate === undefined ? undefined : `day-${group.civilDate}`;
}

function shouldShowGroupTitle(input: {
  group: DisplayedTaskGroup;
  groupCount: number;
  allEmpty: boolean;
  viewTitle: string;
}): boolean {
  const { group, groupCount, allEmpty, viewTitle } = input;
  if (
    group.title === "No section" &&
    groupCount === 1 &&
    group.sectionId === undefined
  ) {
    return false;
  }
  if (group.title === viewTitle) return false;
  return (
    !allEmpty || group.sectionId !== undefined || group.civilDate !== undefined
  );
}

export function TaskListGroupSection(props: {
  group: DisplayedTaskGroup;
  groupIndex: number;
  groupCount: number;
  allEmpty: boolean;
  viewTitle: string;
  actions: ReactNode;
  allTasks: readonly Task[];
  projects: readonly Project[];
  projectById: ReadonlyMap<string, Project>;
  labelById: ReadonlyMap<string, Label>;
  subtasksByParent: ReadonlyMap<string, Task[]>;
  showProjectBadge: boolean;
  selectedId: string | undefined;
  multiSelected: readonly string[];
  canWrite: boolean;
  canReorder: boolean;
  timeZone: string;
  today: CivilDay;
  data: WorkspaceData | undefined;
  destination: Destination | undefined;
  taskHref: ((task: Task) => string) | undefined;
  dropTarget: DropTargetState;
  onToggleRow: (task: Task, groupIndex: number, itemIndex: number) => void;
  onOpen: (task: Task) => void;
  onSelectClick: (task: Task, event: MouseEvent) => boolean;
  onCommand: CommandHandler | undefined;
  onAskDelete: ((task: Task) => void) | undefined;
  onDragStart: (groupId: string, itemIndex: number) => void;
  onDragOver: (
    groupId: string,
    index: number,
    event: DragEvent<HTMLLIElement>,
  ) => void;
  onDrop: (
    groupId: string,
    tasksInGroup: readonly Task[],
    index: number,
    event: DragEvent<HTMLLIElement>,
  ) => void;
  onDragEnd: () => void;
}) {
  const { group } = props;
  const showTitle = shouldShowGroupTitle({
    group,
    groupCount: props.groupCount,
    allEmpty: props.allEmpty,
    viewTitle: props.viewTitle,
  });
  const hasActions = props.actions !== undefined && props.actions !== null;
  const liveTasks = group.items.map((item) => item.task);
  const inlineContext =
    props.canWrite &&
    !group.overdue &&
    props.data !== undefined &&
    props.destination !== undefined &&
    props.onCommand !== undefined
      ? {
          data: props.data,
          destination: props.destination,
          onCommand: props.onCommand,
        }
      : null;

  return (
    <section
      className={group.overdue ? "group overdue" : "group"}
      id={showTitle ? undefined : groupHeadingId(group)}
    >
      {showTitle || hasActions ? (
        <div className="group-heading">
          {showTitle ? <h2 id={groupHeadingId(group)}>{group.title}</h2> : null}
          {props.actions}
        </div>
      ) : null}
      {group.items.length === 0 ? null : (
        <ul className="tasks">
          {group.items.map((item, itemIndex) => (
            <TaskRow
              key={item.task.id}
              task={item.task}
              allTasks={props.allTasks}
              subtasks={props.subtasksByParent.get(item.task.id) ?? []}
              project={props.projectById.get(item.task.project_id)}
              projects={props.projects}
              labels={item.task.label_ids.flatMap(
                (id) => props.labelById.get(id) ?? [],
              )}
              showProjectBadge={props.showProjectBadge}
              viewTitle={props.viewTitle}
              isOverdueGroup={group.overdue}
              selected={props.selectedId === item.task.id}
              multiSelected={props.multiSelected.includes(item.task.id)}
              canWrite={props.canWrite}
              canReorder={props.canReorder}
              timeZone={props.timeZone}
              today={props.today}
              taskHref={props.taskHref?.(item.task)}
              completingPhase={item.completingPhase}
              dropIndicator={
                props.dropTarget?.groupId === group.id &&
                props.dropTarget.index === itemIndex
                  ? props.dropTarget.edge
                  : null
              }
              onToggle={() => {
                props.onToggleRow(item.task, props.groupIndex, itemIndex);
              }}
              onOpen={props.onOpen}
              onSelectClick={props.onSelectClick}
              onCommand={props.onCommand}
              onAskDelete={props.onAskDelete}
              onDragStart={() => {
                props.onDragStart(group.id, itemIndex);
              }}
              onDragOver={(event) => {
                props.onDragOver(group.id, itemIndex, event);
              }}
              onDrop={(event) => {
                props.onDrop(group.id, liveTasks, itemIndex, event);
              }}
              onDragEnd={props.onDragEnd}
            />
          ))}
        </ul>
      )}
      {inlineContext === null ? null : (
        <InlineAddTask
          data={inlineContext.data}
          destination={inlineContext.destination}
          today={props.today}
          timeZone={props.timeZone}
          sectionId={group.sectionId}
          civilDate={group.civilDate}
          onCommand={inlineContext.onCommand}
        />
      )}
    </section>
  );
}
