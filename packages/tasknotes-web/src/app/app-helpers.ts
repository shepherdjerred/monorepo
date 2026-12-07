import type { Task } from "@shepherdjerred/facet-protocol";
import type { workspaceEngine } from "#sync/workspace-engine.ts";
import type { ProjectPreferences } from "#workspace/workspace.ts";
import type { WorkspaceRoute } from "./routes.ts";

export const SCREEN_HEADINGS = {
  browse: "Browse",
  search: "Search",
  settings: "Settings",
  "voice-notes": "Voice Notes",
  missing: "Page unavailable",
};

export function statusText(
  status: ReturnType<typeof workspaceEngine.getSnapshot>,
): string | null {
  if (status.syncStatus === "local") return "On this device";
  if (status.syncStatus === "syncing") return "Syncing…";
  if (status.syncStatus === "offline") return "Offline";
  if (status.pendingCount > 0)
    return `${status.pendingCount.toString()} pending`;
  return status.syncStatus === "synced" ? "Up to date" : null;
}

export function isBoardRoute(
  route: WorkspaceRoute,
  projectId: string | null,
  preferences: ProjectPreferences,
): boolean {
  if (route.screen !== "tasks") return false;
  return (
    (route.destination.kind === "section" &&
      route.destination.section === "board") ||
    (projectId !== null && preferences.layout === "board")
  );
}

export function canReorderRoute(
  route: WorkspaceRoute,
  projectId: string | null,
  preferences: ProjectPreferences,
): boolean {
  if (route.screen !== "tasks") return false;
  return (
    (projectId !== null &&
      preferences.grouping === "section" &&
      preferences.sort === "manual") ||
    (route.destination.kind === "section" &&
      route.destination.section === "inbox")
  );
}

export function adjacentTasks(
  visibleTasks: readonly Task[],
  selected: Task | null,
): { prevTask: Task | null; nextTask: Task | null } {
  if (selected === null) return { prevTask: null, nextTask: null };
  const index = visibleTasks.findIndex((item) => item.id === selected.id);
  return {
    prevTask: index > 0 ? (visibleTasks[index - 1] ?? null) : null,
    nextTask:
      index !== -1 && index < visibleTasks.length - 1
        ? (visibleTasks[index + 1] ?? null)
        : null,
  };
}

export function findSelectedTask(
  tasks: readonly Task[],
  taskId: string | null,
  inactive: ReadonlySet<string>,
): Task | null {
  if (taskId === null) return null;
  return (
    tasks.find(
      (task) =>
        task.id === taskId &&
        !task.is_deleted &&
        !inactive.has(task.project_id),
    ) ??
    tasks.find((task) => task.id === taskId && !task.is_deleted) ??
    null
  );
}
