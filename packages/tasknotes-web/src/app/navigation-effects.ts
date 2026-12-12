import { Priority, type Task } from "@shepherdjerred/facet-protocol";
import { useCallback, useEffect, useRef } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import type { Destination } from "#workspace/workspace.ts";

export function useDraftGuard(dirty: boolean) {
  const blocker = useBlocker(dirty);
  useBeforeUnload(
    useCallback(
      (event) => {
        if (!dirty) return;
        event.preventDefault();
      },
      [dirty],
    ),
  );
  return blocker;
}

function editing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
    ) !== null
  );
}

function focusAdjacentTask(direction: -1 | 1): void {
  const tasks = [...document.querySelectorAll("[data-task-link]")];
  const active = document.activeElement;
  const current = active === null ? -1 : tasks.indexOf(active);
  const end = direction === 1 ? 0 : tasks.length - 1;
  const index = current === -1 ? end : current + direction;
  const next = tasks[index];
  if (next instanceof HTMLElement) next.focus();
}

function focusedTaskId(): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  const direct = active.getAttribute("data-task-link");
  if (direct !== null) return direct;
  const row = active.closest<HTMLElement>("[data-task-id]");
  return row?.getAttribute("data-task-id") ?? null;
}

function triggerInlineAdd(): boolean {
  const trigger = document.querySelector<HTMLButtonElement>(
    '[data-inline-add-trigger="true"]',
  );
  if (trigger === null) return false;
  trigger.click();
  return true;
}

const PRIORITY_BY_KEY: Readonly<Record<string, Priority>> = {
  "1": Priority.P1,
  "2": Priority.P2,
  "3": Priority.P3,
  "4": Priority.P4,
};

const GO_DESTINATIONS: Readonly<Record<string, Destination>> = {
  i: { kind: "section", section: "inbox" },
  t: { kind: "section", section: "today" },
  u: { kind: "section", section: "upcoming" },
  c: { kind: "section", section: "completed" },
  b: { kind: "section", section: "board" },
};

type KeyOptions = {
  canWrite: boolean;
  tasks: readonly Task[];
  selectedTask: Task | null;
  search: () => void;
  closeTask: () => void;
  openTask: (task: Task) => void;
  openCapture: () => void;
  toggleSidebar: () => void;
  openPalette: () => void;
  openShortcuts: () => void;
  onDestination: (destination: Destination) => void;
  onSetPriority: (task: Task, priority: Priority) => void;
  onTaskQuickModal: (kind: "schedule" | "labels" | "move", task: Task) => void;
};

function canMoveFocus(target: EventTarget | null): boolean {
  return (
    target === document.body ||
    (target instanceof HTMLElement && target.matches("[data-task-link]"))
  );
}

function handleGlobalShortcut(
  event: KeyboardEvent,
  lower: string,
  current: KeyOptions,
): boolean {
  if (event.key === "/") {
    current.search();
    return true;
  }
  if (lower === "m") {
    current.toggleSidebar();
    return true;
  }
  if (lower === "q" && current.canWrite) {
    current.openCapture();
    return true;
  }
  if (lower === "a" && current.canWrite && current.selectedTask === null) {
    if (!triggerInlineAdd()) current.openCapture();
    return true;
  }
  if (
    current.selectedTask === null &&
    (event.key === "ArrowDown" || event.key === "ArrowUp") &&
    canMoveFocus(event.target)
  ) {
    focusAdjacentTask(event.key === "ArrowDown" ? 1 : -1);
    return true;
  }
  return false;
}

function handleTaskShortcut(
  key: string,
  lower: string,
  task: Task,
  current: KeyOptions,
): boolean {
  const priority = PRIORITY_BY_KEY[key];
  if (priority !== undefined) {
    current.onSetPriority(task, priority);
    return true;
  }
  if (lower === "e" && current.selectedTask === null) {
    current.openTask(task);
    return true;
  }
  if (lower === "t") {
    current.onTaskQuickModal("schedule", task);
    return true;
  }
  if (lower === "l") {
    current.onTaskQuickModal("labels", task);
    return true;
  }
  if (lower === "v") {
    current.onTaskQuickModal("move", task);
    return true;
  }
  return false;
}

function activeTaskFor(current: KeyOptions): Task | undefined {
  if (current.selectedTask !== null) return current.selectedTask;
  const focusedId = focusedTaskId();
  return focusedId === null
    ? undefined
    : current.tasks.find((task) => task.id === focusedId);
}

export function useWorkspaceKeys(options: KeyOptions) {
  const pendingGoRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    function clearPendingGo(): void {
      if (pendingGoRef.current !== null) {
        globalThis.clearTimeout(pendingGoRef.current);
        pendingGoRef.current = null;
      }
    }

    function dispatchPlainKey(
      event: KeyboardEvent,
      lower: string,
      current: KeyOptions,
    ): void {
      if (pendingGoRef.current !== null) {
        clearPendingGo();
        const destination = GO_DESTINATIONS[lower];
        if (destination !== undefined) {
          event.preventDefault();
          current.onDestination(destination);
          return;
        }
      }
      if (event.key === "?") {
        event.preventDefault();
        current.openShortcuts();
        return;
      }
      if (event.shiftKey) return;
      if (lower === "g" && current.selectedTask === null) {
        pendingGoRef.current = globalThis.setTimeout(() => {
          pendingGoRef.current = null;
        }, 800);
        return;
      }
      if (handleGlobalShortcut(event, lower, current)) {
        event.preventDefault();
        return;
      }
      const task = activeTaskFor(current);
      if (
        task !== undefined &&
        current.canWrite &&
        handleTaskShortcut(event.key, lower, task, current)
      ) {
        event.preventDefault();
      }
    }

    function handleKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const current = optionsRef.current;
      const lower = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && !event.altKey && lower === "k") {
        event.preventDefault();
        current.openPalette();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (current.selectedTask !== null && event.key === "Escape") {
        event.preventDefault();
        current.closeTask();
        return;
      }
      if (!editing(event.target)) dispatchPlainKey(event, lower, current);
    }

    globalThis.addEventListener("keydown", handleKey);
    return () => {
      clearPendingGo();
      globalThis.removeEventListener("keydown", handleKey);
    };
  }, []);
}
