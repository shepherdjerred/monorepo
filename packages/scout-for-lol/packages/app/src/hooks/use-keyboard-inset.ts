import { useSyncExternalStore } from "react";

/**
 * How much of the bottom of the page an on-screen keyboard covers, in pixels.
 *
 * A phone's keyboard shrinks what is visible but not the page, so something
 * stuck to the bottom would sit behind it. Pinch zoom shrinks it as well and
 * is not a keyboard, so it counts for nothing.
 */
export function useKeyboardInset(): number {
  return useSyncExternalStore(subscribe, coveredByKeyboard);
}

function subscribe(onChange: () => void): () => void {
  const viewport = globalThis.visualViewport;
  viewport?.addEventListener("resize", onChange);
  viewport?.addEventListener("scroll", onChange);
  return () => {
    viewport?.removeEventListener("resize", onChange);
    viewport?.removeEventListener("scroll", onChange);
  };
}

function coveredByKeyboard(): number {
  const viewport = globalThis.visualViewport;
  if (viewport === null || viewport.scale > 1.01) return 0;
  const covered = window.innerHeight - viewport.height - viewport.offsetTop;
  return Math.max(0, Math.round(covered));
}
