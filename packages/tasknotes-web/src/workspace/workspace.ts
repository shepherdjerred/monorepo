import {
  Priority,
  type Filter,
  type Label,
  type Project,
  type Section,
  type Task,
} from "@shepherdjerred/facet-protocol";
import {
  addDays,
  compareCivilDays,
  dayHeading,
  dayNumber,
  effectiveCivilDay,
  formatWeekdayShort,
  type CivilDay,
} from "./civil-day.ts";
import type { WorkspaceData } from "#sync/sync.ts";

export type Destination =
  | {
      kind: "section";
      section: "inbox" | "today" | "upcoming" | "completed" | "board";
    }
  | { kind: "project"; id: string }
  | { kind: "label"; id: string }
  | { kind: "filter"; id: string };

export type TaskGroup = {
  id: string;
  title: string;
  overdue: boolean;
  civilDate?: CivilDay;
  sectionId?: string;
  tasks: Task[];
};

export type WeekDay = {
  offset: number;
  civilDate: CivilDay;
  weekdayShort: string;
  dayNumber: string;
  taskCount: number;
};

export type WorkspaceView = {
  title: string;
  groups: TaskGroup[];
  week: WeekDay[];
  message?: string;
};

export type ProjectPreferences = {
  layout: "list" | "board";
  grouping: "section" | "priority";
  sort: "manual" | "title" | "priority";
  showCompleted?: boolean;
};

export const defaultProjectPreferences: ProjectPreferences = {
  layout: "list",
  grouping: "section",
  sort: "manual",
};

const PRIORITY_RANK: Record<Priority, number> = {
  [Priority.P1]: 1,
  [Priority.P2]: 2,
  [Priority.P3]: 3,
  [Priority.P4]: 4,
};

export function sortTasks(left: Task, right: Task): number {
  if (left.child_order !== right.child_order) {
    return left.child_order - right.child_order;
  }
  const priority = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
  if (priority !== 0) return priority;
  if (left.created_at < right.created_at) return -1;
  return left.created_at > right.created_at ? 1 : 0;
}

function sortByDue(left: Task, right: Task, timeZone: string): number {
  const leftDue = effectiveCivilDay(left, timeZone) ?? "";
  const rightDue = effectiveCivilDay(right, timeZone) ?? "";
  if (leftDue !== rightDue) return leftDue < rightDue ? -1 : 1;
  return sortTasks(left, right);
}

function searchText(value: string): string {
  return value.normalize("NFD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase();
}

export function includesSearch(value: string, search: string): boolean {
  return searchText(value).includes(searchText(search.trim()));
}

export function matchesSearch(task: Task, search: string): boolean {
  return (
    includesSearch(task.title, search) ||
    includesSearch(task.description, search)
  );
}

const inactiveProjectsCache = new WeakMap<readonly Project[], Set<string>>();

export function inactiveProjectIds(projects: readonly Project[]): Set<string> {
  const cached = inactiveProjectsCache.get(projects);
  if (cached !== undefined) return cached;
  const inactive = new Set(
    projects
      .filter((project) => project.is_archived || project.is_deleted)
      .map((project) => project.id),
  );
  const children = new Map<string, Project[]>();
  for (const project of projects) {
    if (project.parent_id === undefined || project.parent_id === "") continue;
    const list = children.get(project.parent_id) ?? [];
    list.push(project);
    children.set(project.parent_id, list);
  }
  const pending = [...inactive];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) break;
    for (const child of children.get(id) ?? []) {
      if (inactive.has(child.id)) continue;
      inactive.add(child.id);
      pending.push(child.id);
    }
  }
  inactiveProjectsCache.set(projects, inactive);
  return inactive;
}

function compareProjects(left: Project, right: Project): number {
  if (left.is_inbox !== right.is_inbox) return left.is_inbox ? -1 : 1;
  if (left.child_order !== right.child_order) {
    return left.child_order - right.child_order;
  }
  return left.name.localeCompare(right.name, undefined, {
    sensitivity: "base",
  });
}

export function activeProjects(projects: readonly Project[]): Project[] {
  const inactive = inactiveProjectIds(projects);
  const active = projects.filter((project) => !inactive.has(project.id));
  const activeIds = new Set(active.map((project) => project.id));
  const childrenByParent = new Map<string, Project[]>();
  const roots: Project[] = [];
  for (const project of active) {
    const parentId = project.parent_id ?? "";
    if (parentId === "" || !activeIds.has(parentId)) {
      roots.push(project);
    } else {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(project);
      childrenByParent.set(parentId, list);
    }
  }
  roots.sort(compareProjects);
  for (const siblings of childrenByParent.values()) {
    siblings.sort(compareProjects);
  }
  const ordered: Project[] = [];
  const visited = new Set<string>();
  function visit(project: Project): void {
    if (visited.has(project.id)) return;
    visited.add(project.id);
    ordered.push(project);
    for (const child of childrenByParent.get(project.id) ?? []) {
      visit(child);
    }
  }
  for (const root of roots) visit(root);
  for (const project of active.toSorted(compareProjects)) visit(project);
  return ordered;
}

export function activeLabels(labels: readonly Label[]): Label[] {
  return labels
    .filter((label) => !label.is_deleted)
    .sort((left, right) => left.item_order - right.item_order);
}

export function activeFilters(filters: readonly Filter[]): Filter[] {
  return filters
    .filter((filter) => !filter.is_deleted)
    .sort((left, right) => left.item_order - right.item_order);
}

export function workspaceSearch(
  data: WorkspaceData,
  search: string,
  includeCompleted: boolean,
) {
  const projects = activeProjects(data.projects);
  const inactive = inactiveProjectIds(data.projects);
  const labels = activeLabels(data.labels);
  const filters = activeFilters(data.filters);
  if (search.trim() === "")
    return { tasks: [], projects: [], labels: [], filters: [] };
  return {
    tasks: data.tasks
      .filter(
        (task) =>
          !task.is_deleted &&
          !inactive.has(task.project_id) &&
          (includeCompleted || !task.completed) &&
          matchesSearch(task, search),
      )
      .sort(sortTasks),
    projects: projects.filter((project) =>
      includesSearch(project.name, search),
    ),
    labels: labels.filter((label) => includesSearch(label.name, search)),
    filters: filters.filter((filter) => includesSearch(filter.name, search)),
  };
}

function topLevelOpen(data: WorkspaceData): Task[] {
  const inactive = inactiveProjectIds(data.projects);
  return data.tasks.filter(
    (task) =>
      !task.is_deleted &&
      !task.completed &&
      (task.parent_id === undefined || task.parent_id === "") &&
      !inactive.has(task.project_id),
  );
}

export function inboxTasks(data: WorkspaceData, search: string): Task[] {
  const inboxIds = new Set(
    activeProjects(data.projects)
      .filter((project) => project.is_inbox)
      .map((project) => project.id),
  );
  return topLevelOpen(data)
    .filter((task) =>
      inboxIds.size === 0
        ? task.project_id === ""
        : inboxIds.has(task.project_id) || task.project_id === "",
    )
    .filter((task) => matchesSearch(task, search))
    .sort(sortTasks);
}

export function todayGroups(
  data: WorkspaceData,
  search: string,
  current: CivilDay,
  timeZone: string,
): TaskGroup[] {
  const overdue: Task[] = [];
  const dueToday: Task[] = [];
  for (const task of topLevelOpen(data)) {
    if (!matchesSearch(task, search)) continue;
    const due = effectiveCivilDay(task, timeZone);
    if (due === undefined) continue;
    const order = compareCivilDays(due, current);
    if (order < 0) overdue.push(task);
    else if (order === 0) dueToday.push(task);
  }
  const groups: TaskGroup[] = [];
  if (overdue.length > 0) {
    groups.push({
      id: "overdue",
      title: "Overdue",
      overdue: true,
      tasks: overdue.sort((left, right) => sortByDue(left, right, timeZone)),
    });
  }
  groups.push({
    id: "today",
    title: "Due today",
    overdue: false,
    civilDate: current,
    tasks: dueToday.sort(sortTasks),
  });
  return groups;
}

export function upcomingWeek(
  data: WorkspaceData,
  current: CivilDay,
  timeZone: string,
  offset: number,
): WeekDay[] {
  const open = topLevelOpen(data);
  const days: WeekDay[] = [];
  for (let index = 0; index < 7; index += 1) {
    const dayOffset = offset + index;
    const civilDate = addDays(current, dayOffset);
    days.push({
      offset: dayOffset,
      civilDate,
      weekdayShort: formatWeekdayShort(civilDate),
      dayNumber: dayNumber(civilDate),
      taskCount: open.filter(
        (task) => effectiveCivilDay(task, timeZone) === civilDate,
      ).length,
    });
  }
  return days;
}

export function upcomingGroups(input: {
  data: WorkspaceData;
  search: string;
  current: CivilDay;
  timeZone: string;
  offset: number;
}): TaskGroup[] {
  const { data, search, current, timeZone, offset } = input;
  const start = addDays(current, offset);
  const end = addDays(current, offset + 28);
  const byDate = new Map<CivilDay, Task[]>();
  const overdue: Task[] = [];
  for (const task of topLevelOpen(data)) {
    if (!matchesSearch(task, search)) continue;
    const due = effectiveCivilDay(task, timeZone);
    if (due === undefined) continue;
    if (offset === 0 && compareCivilDays(due, current) < 0) {
      overdue.push(task);
      continue;
    }
    if (compareCivilDays(due, start) >= 0) {
      const list = byDate.get(due) ?? [];
      list.push(task);
      byDate.set(due, list);
    }
  }
  const groups: TaskGroup[] = [];
  if (overdue.length > 0) {
    groups.push({
      id: "overdue",
      title: "Overdue",
      overdue: true,
      tasks: overdue.sort((left, right) => sortByDue(left, right, timeZone)),
    });
  }
  const windowDays: CivilDay[] = [];
  for (let index = 0; index < 28; index += 1) {
    windowDays.push(addDays(current, offset + index));
  }
  const later = [...byDate.keys()].filter(
    (day) => compareCivilDays(day, end) >= 0,
  );
  const dates = [...new Set([...windowDays, ...later])].sort(compareCivilDays);
  for (const civilDate of dates) {
    groups.push({
      id: `upcoming.${civilDate}`,
      title: dayHeading(civilDate, current),
      overdue: false,
      civilDate,
      tasks: (byDate.get(civilDate) ?? []).sort(sortTasks),
    });
  }
  return groups;
}

export function completedTasks(data: WorkspaceData, search: string): Task[] {
  return data.tasks
    .filter(
      (task) =>
        !task.is_deleted &&
        task.completed &&
        (task.parent_id === undefined || task.parent_id === "") &&
        matchesSearch(task, search),
    )
    .sort((left, right) => {
      const leftKey = left.completed_at ?? left.updated_at;
      const rightKey = right.completed_at ?? right.updated_at;
      if (leftKey === rightKey) return 0;
      return leftKey < rightKey ? 1 : -1;
    });
}

export function sectionsIn(data: WorkspaceData, projectId: string): Section[] {
  return data.sections
    .filter(
      (section) =>
        section.project_id === projectId &&
        !section.is_deleted &&
        !section.is_archived,
    )
    .sort((left, right) => left.section_order - right.section_order);
}

export function projectGroups(
  data: WorkspaceData,
  projectId: string,
  search: string,
  preferences = defaultProjectPreferences,
): TaskGroup[] {
  const projectTasks = topLevelOpen(data)
    .filter(
      (task) => task.project_id === projectId && matchesSearch(task, search),
    )
    .sort((left, right) => {
      if (preferences.sort === "title")
        return left.title.localeCompare(right.title) || sortTasks(left, right);
      return preferences.sort === "priority"
        ? PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] ||
            sortTasks(left, right)
        : sortTasks(left, right);
    });
  if (preferences.grouping === "priority") {
    return Object.values(Priority)
      .map((priority) => ({
        id: `project.${projectId}.${priority}`,
        title:
          priority === Priority.P4
            ? "No priority"
            : `Priority ${PRIORITY_RANK[priority].toString()}`,
        overdue: false,
        tasks: projectTasks.filter((task) => task.priority === priority),
      }))
      .filter((group) => group.tasks.length > 0);
  }
  const sections = sectionsIn(data, projectId);
  const known = new Set(sections.map((section) => section.id));
  const unsectioned = projectTasks.filter((task) => {
    return (
      task.section_id === undefined ||
      task.section_id === "" ||
      !known.has(task.section_id)
    );
  });
  const groups: TaskGroup[] = [];
  if (unsectioned.length > 0 || sections.length === 0) {
    groups.push({
      id: `project.${projectId}.none`,
      title: "No section",
      overdue: false,
      tasks: unsectioned,
    });
  }
  for (const section of sections) {
    groups.push({
      id: `project.${projectId}.section.${section.id}`,
      title: section.name,
      overdue: false,
      sectionId: section.id,
      tasks: projectTasks.filter((task) => task.section_id === section.id),
    });
  }
  return groups;
}

export function globalPriorityBoardColumns(
  data: WorkspaceData,
  search = "",
): TaskGroup[] {
  const open = topLevelOpen(data)
    .filter((task) => matchesSearch(task, search))
    .sort(sortTasks);
  return Object.values(Priority).map((priority) => ({
    id: `board.priority.${priority}`,
    title:
      priority === Priority.P4
        ? "No priority"
        : `Priority ${PRIORITY_RANK[priority].toString()}`,
    overdue: false,
    tasks: open.filter((task) => task.priority === priority),
  }));
}

export function labelTasks(
  data: WorkspaceData,
  labelId: string,
  search: string,
): Task[] {
  return topLevelOpen(data)
    .filter(
      (task) => task.label_ids.includes(labelId) && matchesSearch(task, search),
    )
    .sort(sortTasks);
}

export function projectDepth(
  projects: readonly Project[],
  project: Project,
): number {
  let depth = 0;
  let parentId = project.parent_id;
  const seen = new Set<string>([project.id]);
  while (parentId !== undefined && parentId !== "" && !seen.has(parentId)) {
    seen.add(parentId);
    depth += 1;
    parentId = projects.find((item) => item.id === parentId)?.parent_id;
    if (depth > 6) break;
  }
  return depth;
}
