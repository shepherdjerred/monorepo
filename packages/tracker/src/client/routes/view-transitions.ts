import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { AnyRouter, RouterHistory } from "@tanstack/react-router";

/** The pages a running view transition moves between, by pathname. */
type Morph = { readonly current: string; readonly next: string };

let morph: Morph | undefined;
const listeners = new Set<() => void>();

function setMorph(next: Morph | undefined) {
  morph = next;
  for (const listener of listeners) listener();
}

/** Clears the morph once its transition has run, or was skipped. */
async function settle(transition: ViewTransition) {
  try {
    await transition.finished;
  } catch {
    // A skipped transition still changed the page.
  }
  setMorph(undefined);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * True while a view transition moves to or from `path`, so the element that
 * morphs can name itself for the transition (`data-vt-subject`) in the old
 * snapshot and the new one alike.
 */
export function useViewTransitionState(path: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () =>
      morph !== undefined && (morph.current === path || morph.next === path),
  );
}

const traversals = new Set(["BACK", "FORWARD", "GO"]);

/**
 * Runs the router's navigations through the View Transitions API: one asked
 * for with `viewTransition`, and Back or Forward across such a navigation,
 * so a page that morphed in morphs back out. Only when the browser has
 * same-document view transitions and `allowed()` says motion is on; anywhere
 * else the page changes at once. Before the old page is captured the morph
 * is published synchronously, so `useViewTransitionState` marks its subject
 * in both snapshots; it clears when the transition finishes.
 */
export function installViewTransitions(
  router: AnyRouter,
  history: RouterHistory,
  allowed: () => boolean,
): void {
  /** Pathnames a transition ran from, and the pathnames it ran to. */
  const applied = new Map<string, Set<string>>();
  let traversal = false;
  history.subscribe(({ action }) => {
    traversal = traversals.has(action.type);
  });
  router.startViewTransition = (update: () => Promise<void>) => {
    const requested = router.shouldViewTransition === true;
    router.shouldViewTransition = false;
    const current = router.state.resolvedLocation?.pathname;
    const next = router.latestLocation.pathname;
    if (
      current === undefined ||
      current === next ||
      !allowed() ||
      typeof document.startViewTransition !== "function"
    ) {
      return update();
    }
    let chosen: Morph | undefined;
    if (traversal) {
      if (applied.get(current)?.has(next) === true) {
        chosen = { current, next };
      } else if (applied.has(next)) {
        // Back to a page a transition once left: morph as that one did.
        chosen = { current: next, next: current };
      }
    } else if (requested) {
      applied.set(current, new Set([...(applied.get(current) ?? []), next]));
      chosen = { current, next };
    }
    if (chosen === undefined) {
      return update();
    }
    const subject = chosen;
    flushSync(() => {
      setMorph(subject);
    });
    const transition = document.startViewTransition(update);
    void settle(transition);
    return transition.updateCallbackDone;
  };
}
