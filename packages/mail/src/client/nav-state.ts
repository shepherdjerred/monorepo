import { isEditableTarget } from "@shepherdjerred/console-ui";

let activeSearchInput: HTMLInputElement | null = null;
let pendingSearchFocus = false;

export function registerSearchInput(node: HTMLInputElement | null): void {
  activeSearchInput = node;
  if (node !== null && pendingSearchFocus) {
    pendingSearchFocus = false;
    node.focus();
    node.select();
  }
}

export function focusSearchOrQueue(): boolean {
  if (activeSearchInput !== null) {
    activeSearchInput.focus();
    activeSearchInput.select();
    return true;
  }
  pendingSearchFocus = true;
  return false;
}

export function hasPendingSearchFocus(): boolean {
  return pendingSearchFocus;
}

export function clearPendingSearchFocus(): void {
  pendingSearchFocus = false;
}

export function isSlashSearchShortcut(event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly isComposing?: boolean;
  readonly target: EventTarget | null;
}): boolean {
  const modified =
    event.isComposing === true ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey;
  return event.key === "/" && !modified && !isEditableTarget(event.target);
}
