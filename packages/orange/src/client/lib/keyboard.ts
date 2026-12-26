import { useEffect } from "react";
import type { XMirrorPreference } from "@shepherdjerred/orange/shared/categories.ts";
import { rewriteXUrl } from "@shepherdjerred/orange/shared/links.ts";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export type ShortcutHandlers = Readonly<Record<string, () => void>>;

export function openStoryTarget(
  story: { readonly id: number; readonly url: string | null },
  xMirrorPreference: XMirrorPreference,
  openItem: (id: string) => void,
  openExternalInNewTab = true,
): void {
  if (story.url === null) {
    openItem(String(story.id));
  } else {
    const href = rewriteXUrl(story.url, xMirrorPreference);
    if (openExternalInNewTab) {
      globalThis.open(href, "_blank", "noopener,noreferrer");
    } else {
      globalThis.location.assign(href);
    }
  }
}

export function useKeyboardShortcuts(
  handlers: ShortcutHandlers,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector("dialog[open], [role='dialog']") !== null) {
        return;
      }
      // Enter on a focused link or button activates that control.
      if (
        event.key === "Enter" &&
        event.target instanceof Element &&
        event.target.closest("a, button, summary") !== null
      ) {
        return;
      }
      const fn = handlers[event.key];
      if (fn !== undefined) {
        event.preventDefault();
        fn();
      }
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [handlers, enabled]);
}
