export type TaskFocusTarget =
  | { kind: "heading" }
  | { kind: "title"; taskId: string }
  | { kind: "completion"; taskId: string };

/**
 * Mirrors Apple's `FacetTaskListFocus` neighbor algorithm:
 * continue down the list, return to the preceding row when the last row goes away,
 * fall back to the first remaining row, or move to the section heading when empty.
 */
export function nextFocusAfterRemovingRows(
  current: TaskFocusTarget,
  previousIds: readonly string[],
  remainingIds: readonly string[],
): TaskFocusTarget {
  if (current.kind === "heading") return current;
  const index = previousIds.indexOf(current.taskId);
  if (index === -1 || remainingIds.includes(current.taskId)) return current;
  const available = new Set(remainingIds);
  const after = previousIds.slice(index).find((id) => available.has(id));
  const before = previousIds
    .slice(0, index)
    .findLast((id) => available.has(id));
  const neighbor = after ?? before ?? remainingIds[0];
  if (neighbor === undefined) return { kind: "heading" };
  return { kind: current.kind, taskId: neighbor };
}

export function readTaskFocusTarget(
  element: Element | null,
): TaskFocusTarget | null {
  if (!(element instanceof HTMLElement)) return null;
  const completeId = element.dataset["taskComplete"];
  if (completeId !== undefined && completeId !== "") {
    return { kind: "completion", taskId: completeId };
  }
  const linkId = element.dataset["taskLink"];
  if (linkId !== undefined && linkId !== "") {
    return { kind: "title", taskId: linkId };
  }
  return null;
}

export type FocusContainerLike = {
  querySelector: (selector: string) => FocusableLike | null;
};

export type FocusableLike = {
  focus: (options?: FocusOptions) => void;
};

function escapeSelectorValue(value: string): string {
  const cssApi: unknown = Reflect.get(globalThis, "CSS");
  if (
    typeof cssApi === "object" &&
    cssApi !== null &&
    typeof Reflect.get(cssApi, "escape") === "function"
  ) {
    return globalThis.CSS.escape(value);
  }
  return value.replaceAll(/(["\\])/gu, String.raw`\$1`);
}

export function focusTaskTarget(
  container: FocusContainerLike | null,
  target: TaskFocusTarget,
  heading: FocusableLike | null,
): boolean {
  if (target.kind === "heading") {
    heading?.focus({ preventScroll: true });
    return heading !== null;
  }
  if (container !== null) {
    const escaped = escapeSelectorValue(target.taskId);
    const primarySelector =
      target.kind === "completion"
        ? `[data-task-complete="${escaped}"]`
        : `[data-task-link="${escaped}"]`;
    const fallbackSelector = `[data-task-link="${escaped}"]`;
    const match =
      container.querySelector(primarySelector) ??
      container.querySelector(fallbackSelector);
    if (match !== null) {
      match.focus({ preventScroll: true });
      return true;
    }
  }
  heading?.focus({ preventScroll: true });
  return heading !== null;
}
