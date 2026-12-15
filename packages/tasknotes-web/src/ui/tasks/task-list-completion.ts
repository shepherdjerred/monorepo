import type { Task } from "@shepherdjerred/facet-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TaskGroup, WorkspaceView } from "#workspace/workspace.ts";

export const COMPLETION_HOLD_MS = 500;
export const COMPLETION_COLLAPSE_MS = 200;

export type CompletionPhase = "holding" | "collapsing";

export type DepartingTaskEntry = {
  readonly task: Task;
  readonly groupId: string;
  readonly groupTitle: string;
  readonly groupOverdue: boolean;
  readonly groupCivilDate?: string | undefined;
  readonly groupSectionId?: string | undefined;
  readonly groupIndex: number;
  readonly index: number;
  readonly phase: CompletionPhase;
};

export type CompletionBurstController = {
  hold: (entry: Omit<DepartingTaskEntry, "phase">) => void;
  cancelTask: (taskId: string) => void;
  clear: () => void;
  entries: () => readonly DepartingTaskEntry[];
};

export function createCompletionBurstController(options: {
  holdMs?: number;
  collapseMs?: number;
  onChange: (entries: readonly DepartingTaskEntry[]) => void;
}): CompletionBurstController {
  const holdMs = options.holdMs ?? COMPLETION_HOLD_MS;
  const collapseMs = options.collapseMs ?? COMPLETION_COLLAPSE_MS;
  const map = new Map<string, DepartingTaskEntry>();
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let collapseTimer: ReturnType<typeof setTimeout> | null = null;

  function emit(): void {
    options.onChange([...map.values()]);
  }

  function clearTimers(): void {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (collapseTimer !== null) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
  }

  function finishCollapse(): void {
    collapseTimer = null;
    let changed = false;
    for (const [id, entry] of map) {
      if (entry.phase === "collapsing") {
        map.delete(id);
        changed = true;
      }
    }
    if (changed) emit();
  }

  function beginCollapse(): void {
    holdTimer = null;
    let transitioned = false;
    for (const [id, entry] of map) {
      if (entry.phase === "holding") {
        map.set(id, { ...entry, phase: "collapsing" });
        transitioned = true;
      }
    }
    if (!transitioned) return;
    if (collapseMs <= 0) {
      finishCollapse();
      return;
    }
    emit();
    if (collapseTimer !== null) clearTimeout(collapseTimer);
    collapseTimer = setTimeout(finishCollapse, collapseMs);
  }

  function hold(entry: Omit<DepartingTaskEntry, "phase">): void {
    map.set(entry.task.id, {
      ...entry,
      task: { ...entry.task, completed: true },
      phase: "holding",
    });
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = setTimeout(beginCollapse, holdMs);
    emit();
  }

  function cancelTask(taskId: string): void {
    if (!map.delete(taskId)) return;
    const hasHolding = [...map.values()].some((e) => e.phase === "holding");
    if (!hasHolding && holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    const hasCollapsing = [...map.values()].some(
      (e) => e.phase === "collapsing",
    );
    if (!hasCollapsing && collapseTimer !== null) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
    emit();
  }

  function clear(): void {
    clearTimers();
    if (map.size === 0) return;
    map.clear();
    emit();
  }

  function entries(): readonly DepartingTaskEntry[] {
    return [...map.values()];
  }

  return { hold, cancelTask, clear, entries };
}

export type DisplayedTaskItem = {
  readonly task: Task;
  readonly completingPhase: CompletionPhase | undefined;
};

export type DisplayedTaskGroup = Omit<TaskGroup, "tasks"> & {
  readonly items: readonly DisplayedTaskItem[];
};

function syntheticGroupFrom(sample: DepartingTaskEntry): DisplayedTaskGroup {
  return {
    id: sample.groupId,
    title: sample.groupTitle,
    overdue: sample.groupOverdue,
    ...(sample.groupCivilDate === undefined
      ? {}
      : { civilDate: sample.groupCivilDate }),
    ...(sample.groupSectionId === undefined
      ? {}
      : { sectionId: sample.groupSectionId }),
    items: [],
  };
}

function insertDepartingGroup(
  merged: DisplayedTaskGroup[],
  groupId: string,
  entries: DepartingTaskEntry[],
): void {
  entries.sort((left, right) => left.index - right.index);
  let targetIndex = merged.findIndex((group) => group.id === groupId);
  if (targetIndex === -1) {
    const sample = entries[0];
    if (sample === undefined) return;
    targetIndex = Math.min(Math.max(0, sample.groupIndex), merged.length);
    merged.splice(targetIndex, 0, syntheticGroupFrom(sample));
  }
  const target = merged[targetIndex];
  if (target === undefined) return;
  const items = [...target.items];
  for (const entry of entries) {
    const position = Math.min(Math.max(0, entry.index), items.length);
    items.splice(position, 0, {
      task: entry.task,
      completingPhase: entry.phase,
    });
  }
  merged[targetIndex] = { ...target, items };
}

export function mergeDepartingGroups(
  groups: readonly TaskGroup[],
  departing: readonly DepartingTaskEntry[],
): DisplayedTaskGroup[] {
  const liveIds = new Set(
    groups.flatMap((group) => group.tasks.map((task) => task.id)),
  );
  const activeDeparting = departing.filter(
    (entry) => !liveIds.has(entry.task.id),
  );
  const merged: DisplayedTaskGroup[] = groups.map((group) => ({
    ...group,
    items: group.tasks.map((task) => ({ task, completingPhase: undefined })),
  }));
  if (activeDeparting.length === 0) return merged;

  const byGroup = new Map<string, DepartingTaskEntry[]>();
  for (const entry of activeDeparting) {
    const bucket = byGroup.get(entry.groupId) ?? [];
    bucket.push(entry);
    byGroup.set(entry.groupId, bucket);
  }
  for (const [groupId, entries] of byGroup) {
    insertDepartingGroup(merged, groupId, entries);
  }
  return merged;
}

function reducedMotionEnabled(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function useCompletionChoreography(
  view: WorkspaceView,
  onToggle: (task: Task) => void,
) {
  const [departing, setDeparting] = useState<readonly DepartingTaskEntry[]>([]);
  const [controller] = useState(() =>
    createCompletionBurstController({
      holdMs: COMPLETION_HOLD_MS,
      collapseMs: reducedMotionEnabled() ? 0 : COMPLETION_COLLAPSE_MS,
      onChange: setDeparting,
    }),
  );
  const previousViewTitleRef = useRef(view.title);

  useEffect(() => {
    return () => {
      controller.clear();
    };
  }, [controller]);

  useEffect(() => {
    if (previousViewTitleRef.current !== view.title) {
      previousViewTitleRef.current = view.title;
      controller.clear();
      return;
    }
    const liveIds = new Set<string>();
    for (const group of view.groups) {
      for (const task of group.tasks) liveIds.add(task.id);
    }
    for (const entry of controller.entries()) {
      if (liveIds.has(entry.task.id)) {
        controller.cancelTask(entry.task.id);
      }
    }
  }, [controller, view]);

  const displayedGroups = useMemo(
    () => mergeDepartingGroups(view.groups, departing),
    [departing, view.groups],
  );

  const handleToggle = useCallback(
    (task: Task, groupIndex: number, itemIndex: number) => {
      const isDeparting = controller
        .entries()
        .some((entry) => entry.task.id === task.id);
      if (isDeparting) return;
      if (!task.completed && !task.is_recurring) {
        const group = displayedGroups[groupIndex];
        if (group !== undefined) {
          controller.hold({
            task,
            groupId: group.id,
            groupTitle: group.title,
            groupOverdue: group.overdue,
            groupCivilDate: group.civilDate,
            groupSectionId: group.sectionId,
            groupIndex,
            index: itemIndex,
          });
        }
      }
      onToggle(task);
    },
    [controller, displayedGroups, onToggle],
  );

  return { displayedGroups, handleToggle };
}
