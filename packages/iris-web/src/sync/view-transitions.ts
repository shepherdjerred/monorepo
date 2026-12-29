import { flushSync } from "react-dom";

export type FocusTargetElement = Pick<HTMLElement, "focus">;

export type ScopedTransitionElement =
  | HTMLElement
  | {
      readonly startViewTransition?: (update: () => void) => unknown;
    };

export type DocumentViewTransitionOptions = {
  readonly types?: readonly string[];
  readonly focusTarget?: () => FocusTargetElement | null;
  readonly onFinished?: () => void;
};

type DocumentTransitionUpdate = () => void | Promise<void>;

function asPromise(value: unknown): Promise<unknown> | null {
  if (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  ) {
    return Promise.resolve(value);
  }
  return null;
}

function readTransitionPromise(
  transition: unknown,
  key: "ready" | "finished",
): Promise<unknown> | null {
  if (typeof transition !== "object" || transition === null) return null;
  return asPromise(Reflect.get(transition, key));
}

async function swallowReadyRejection(transition: unknown): Promise<void> {
  const ready = readTransitionPromise(transition, "ready");
  if (ready === null) return;
  try {
    await ready;
  } catch {
    /* Ignore skipped or aborted view transitions. */
  }
}

async function finalizeAfterTransition(
  finished: Promise<unknown>,
  finalize: () => void,
): Promise<void> {
  try {
    await finished;
  } catch {
    /* Ignore aborted transition; still route focus and run cleanup. */
  } finally {
    finalize();
  }
}

export function supportsDocumentViewTransition(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof Reflect.get(document, "startViewTransition") === "function"
  );
}

export function supportsScopedViewTransition(): boolean {
  return (
    typeof Element !== "undefined" &&
    "startViewTransition" in Element.prototype &&
    typeof Reflect.get(Element.prototype, "startViewTransition") === "function"
  );
}

export function prefersReducedMotion(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function startDocumentTransition(
  update: DocumentTransitionUpdate,
  types: readonly string[] | undefined,
): unknown {
  const startFn: unknown = Reflect.get(document, "startViewTransition");
  if (typeof startFn !== "function") return null;
  if (types === undefined || types.length === 0) {
    return Reflect.apply(startFn, document, [update]);
  }
  const runState = { ran: false };
  const guardedUpdate = (): void | Promise<void> => {
    runState.ran = true;
    return update();
  };
  try {
    return Reflect.apply(startFn, document, [
      { update: guardedUpdate, types: [...types] },
    ]);
  } catch (error) {
    if (runState.ran) throw error;
    return Reflect.apply(startFn, document, [guardedUpdate]);
  }
}

export function runDocumentViewTransition(
  update: DocumentTransitionUpdate,
  options?: DocumentViewTransitionOptions,
): void {
  const finalize = () => {
    options?.focusTarget?.()?.focus({ preventScroll: true });
    options?.onFinished?.();
  };

  if (prefersReducedMotion() || !supportsDocumentViewTransition()) {
    const pending = asPromise(update());
    if (pending === null) {
      finalize();
    } else {
      void finalizeAfterTransition(pending, finalize);
    }
    return;
  }

  const transition = startDocumentTransition(update, options?.types);
  void swallowReadyRejection(transition);
  const finished = readTransitionPromise(transition, "finished");
  if (finished === null) {
    finalize();
  } else {
    void finalizeAfterTransition(finished, finalize);
  }
}

export function runSyncViewTransition(
  update: () => void,
  options?: DocumentViewTransitionOptions,
): void {
  if (prefersReducedMotion() || !supportsDocumentViewTransition()) {
    runDocumentViewTransition(update, options);
    return;
  }
  runDocumentViewTransition(() => {
    flushSync(update);
  }, options);
}

export function runScopedViewTransition(
  scopeEl: ScopedTransitionElement | null,
  update: () => void,
): void {
  if (
    scopeEl === null ||
    prefersReducedMotion() ||
    !supportsScopedViewTransition()
  ) {
    update();
    return;
  }

  const startFn: unknown = Reflect.get(scopeEl, "startViewTransition");
  if (typeof startFn !== "function") {
    update();
    return;
  }

  const transition: unknown = Reflect.apply(startFn, scopeEl, [update]);
  void swallowReadyRejection(transition);
}
