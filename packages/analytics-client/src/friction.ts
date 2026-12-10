export type FrictionElementLike = {
  readonly tagName: string;
  readonly parentElement: FrictionElementLike | null;
  readonly dataset?: Readonly<Record<string, string | undefined>> | undefined;
  getAttribute: (name: string) => string | null;
  closest: (selector: string) => FrictionElementLike | null;
};

export type FrictionElementInfo = {
  readonly tag: string;
  readonly role?: string | undefined;
  readonly track_id?: string | undefined;
};

export type FrictionEventName = "$rageclick" | "$dead_click";

export type FrictionCallback = (
  event: FrictionEventName,
  properties: FrictionElementInfo,
) => void;

export type FrictionDocumentLike = {
  readonly body: unknown;
  readonly documentElement: unknown;
  addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: EventListenerOptions | boolean,
  ) => void;
};

export type FrictionWindowLike = {
  readonly location: { readonly href: string };
  getSelection: () => { toString: () => string } | null;
};

export type FrictionEnvironment = {
  readonly document?: FrictionDocumentLike | undefined;
  readonly window?: FrictionWindowLike | undefined;
  readonly observeMutations?:
    | ((onMutation: () => void) => () => void)
    | undefined;
  readonly now?: (() => number) | undefined;
  readonly setTimeout?:
    | ((callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>)
    | undefined;
  readonly clearTimeout?:
    | ((handle: ReturnType<typeof setTimeout>) => void)
    | undefined;
  readonly resolveTarget?:
    | ((target: EventTarget | null) => FrictionElementLike | null)
    | undefined;
};

export type FrictionOptions = FrictionEnvironment & {
  readonly rageClickThreshold?: number | undefined;
  readonly rageClickWindowMs?: number | undefined;
  readonly rageClickRadiusPx?: number | undefined;
  readonly deadClickDelayMs?: number | undefined;
};

const INTERACTIVE_TAGS = new Set([
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
]);

const INTERACTIVE_ROLES = new Set(["button", "link"]);

const DEFAULT_RAGE_CLICK_THRESHOLD = 3;
const DEFAULT_RAGE_CLICK_WINDOW_MS = 1000;
const DEFAULT_RAGE_CLICK_RADIUS_PX = 30;
const DEFAULT_DEAD_CLICK_DELAY_MS = 500;

/**
 * Extracts strictly privacy-safe element metadata.
 *
 * STRICT PRIVACY INVARIANT: emits ONLY `{ tag, role?, track_id? }` where
 * `track_id` comes solely from `el.closest("[data-track]")?.getAttribute("data-track")`.
 * Never reads `textContent`, `innerText`, `href`, `title`, `aria-label`, or `value`.
 */
export function extractSafeElementInfo(
  element: FrictionElementLike,
): FrictionElementInfo {
  const tag = element.tagName.toLowerCase();
  const rawRole = element.getAttribute("role");
  const role =
    rawRole !== null && rawRole.trim().length > 0 ? rawRole.trim() : undefined;
  const trackOwner = element.closest("[data-track]");
  const rawTrackId = trackOwner?.dataset?.["track"];
  const trackId =
    rawTrackId !== undefined && rawTrackId.trim().length > 0
      ? rawTrackId.trim()
      : undefined;

  return {
    tag,
    ...(role === undefined ? {} : { role }),
    ...(trackId === undefined ? {} : { track_id: trackId }),
  };
}

function isSingleElementInteractive(element: FrictionElementLike): boolean {
  if (INTERACTIVE_TAGS.has(element.tagName.toLowerCase())) {
    return true;
  }
  const role = element.getAttribute("role");
  if (role !== null && INTERACTIVE_ROLES.has(role.trim().toLowerCase())) {
    return true;
  }
  const contentEditable = element.getAttribute("contenteditable");
  if (
    contentEditable !== null &&
    contentEditable.trim().toLowerCase() !== "false"
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true if `element` or any ancestor is natively interactive, carries
 * an interactive ARIA role (`button` or `link`), or is `contenteditable`.
 */
export function isInteractiveElement(element: FrictionElementLike): boolean {
  let current: FrictionElementLike | null = element;
  while (current !== null) {
    if (isSingleElementInteractive(current)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

type ClickRecord = {
  readonly element: FrictionElementLike;
  readonly x: number;
  readonly y: number;
  readonly timestamp: number;
};

export type RageClickDetector = {
  recordClick: (
    element: FrictionElementLike,
    x: number,
    y: number,
    timestamp: number,
  ) => boolean;
  reset: () => void;
};

/** Pure rage-click detector for unit testing and browser event streams. */
export function createRageClickDetector(
  options: {
    readonly threshold?: number | undefined;
    readonly windowMs?: number | undefined;
    readonly radiusPx?: number | undefined;
  } = {},
): RageClickDetector {
  const threshold = options.threshold ?? DEFAULT_RAGE_CLICK_THRESHOLD;
  const windowMs = options.windowMs ?? DEFAULT_RAGE_CLICK_WINDOW_MS;
  const radiusPx = options.radiusPx ?? DEFAULT_RAGE_CLICK_RADIUS_PX;
  let recentClicks: ClickRecord[] = [];

  return {
    recordClick(
      element: FrictionElementLike,
      x: number,
      y: number,
      timestamp: number,
    ): boolean {
      const cutoff = timestamp - windowMs;
      recentClicks = recentClicks.filter((entry) => entry.timestamp >= cutoff);
      recentClicks.push({ element, x, y, timestamp });

      let matching = 0;
      for (const entry of recentClicks) {
        if (
          entry.element === element &&
          Math.hypot(x - entry.x, y - entry.y) <= radiusPx
        ) {
          matching += 1;
        }
      }

      if (matching >= threshold) {
        recentClicks = recentClicks.filter(
          (entry) => entry.element !== element,
        );
        return true;
      }
      return false;
    },
    reset(): void {
      recentClicks = [];
    },
  };
}

function defaultResolveTarget(
  target: EventTarget | null,
): FrictionElementLike | null {
  return typeof Element !== "undefined" && target instanceof Element
    ? target
    : null;
}

function readSelectionText(win: FrictionWindowLike): string {
  try {
    const selection = win.getSelection();
    return selection === null ? "" : selection.toString();
  } catch {
    return "";
  }
}

function noopCleanup(): void {
  // No-op cleanup.
}

function defaultObserveMutations(
  doc: FrictionDocumentLike,
  onMutation: () => void,
): () => void {
  if (typeof MutationObserver === "undefined" || typeof Node === "undefined") {
    return noopCleanup;
  }
  const candidate = doc.body ?? doc.documentElement;
  if (!(candidate instanceof Node)) {
    return noopCleanup;
  }
  try {
    const observer = new MutationObserver(() => {
      onMutation();
    });
    observer.observe(candidate, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
    };
  } catch {
    return noopCleanup;
  }
}

function readCoordinate(event: Event, key: "clientX" | "clientY"): number {
  const value: unknown = Reflect.get(event, key);
  return typeof value === "number" ? value : 0;
}

function getGlobalWindow(): FrictionWindowLike | undefined {
  return "window" in globalThis ? globalThis.window : undefined;
}

/**
 * Attaches privacy-safe `$rageclick` and `$dead_click` listeners to the
 * document. Returns a cleanup function that removes all listeners, timers,
 * and `MutationObserver` instances.
 */
export function attachFrictionListeners(
  onFriction: FrictionCallback,
  options: FrictionOptions = {},
): () => void {
  const doc: FrictionDocumentLike | undefined =
    options.document ??
    (typeof document === "undefined" ? undefined : document);
  const win: FrictionWindowLike | undefined =
    options.window ?? getGlobalWindow();
  if (doc === undefined || win === undefined) {
    return noopCleanup;
  }
  const activeDoc = doc;
  const activeWin = win;

  const now = options.now ?? (() => Date.now());
  const scheduleTimeout =
    options.setTimeout ??
    ((cb: () => void, ms: number) => globalThis.setTimeout(cb, ms));
  const cancelTimeout =
    options.clearTimeout ??
    ((handle: ReturnType<typeof setTimeout>) => {
      globalThis.clearTimeout(handle);
    });
  const resolveTarget = options.resolveTarget ?? defaultResolveTarget;
  const deadClickDelayMs =
    options.deadClickDelayMs ?? DEFAULT_DEAD_CLICK_DELAY_MS;
  const observeMutations =
    options.observeMutations ??
    ((cb: () => void) => defaultObserveMutations(doc, cb));

  const rageDetector = createRageClickDetector({
    threshold: options.rageClickThreshold,
    windowMs: options.rageClickWindowMs,
    radiusPx: options.rageClickRadiusPx,
  });

  const pendingCleanups = new Set<() => void>();

  function scheduleDeadClickCheck(element: FrictionElementLike): void {
    const initialHref = activeWin.location.href;
    const initialSelection = readSelectionText(activeWin);
    let mutated = false;
    let selectionChanged = false;

    const disconnectObserver = observeMutations(() => {
      mutated = true;
    });

    const onSelectionChange = (): void => {
      selectionChanged = true;
    };
    activeDoc.addEventListener("selectionchange", onSelectionChange);

    let timerHandle: ReturnType<typeof setTimeout> | undefined;
    const cleanupCheck = (): void => {
      if (timerHandle !== undefined) {
        cancelTimeout(timerHandle);
        timerHandle = undefined;
      }
      disconnectObserver();
      activeDoc.removeEventListener("selectionchange", onSelectionChange);
      pendingCleanups.delete(cleanupCheck);
    };

    pendingCleanups.add(cleanupCheck);
    timerHandle = scheduleTimeout(() => {
      timerHandle = undefined;
      cleanupCheck();
      const currentHref = activeWin.location.href;
      const currentSelection = readSelectionText(activeWin);
      if (
        !mutated &&
        !selectionChanged &&
        currentHref === initialHref &&
        currentSelection === initialSelection
      ) {
        onFriction("$dead_click", extractSafeElementInfo(element));
      }
    }, deadClickDelayMs);
  }

  const handleClick = (event: Event): void => {
    const element = resolveTarget(event.target);
    if (element === null) {
      return;
    }

    const clientX = readCoordinate(event, "clientX");
    const clientY = readCoordinate(event, "clientY");

    if (rageDetector.recordClick(element, clientX, clientY, now())) {
      onFriction("$rageclick", extractSafeElementInfo(element));
    }

    if (!isInteractiveElement(element)) {
      scheduleDeadClickCheck(element);
    }
  };

  doc.addEventListener("click", handleClick, { capture: true, passive: true });

  return () => {
    doc.removeEventListener("click", handleClick, { capture: true });
    rageDetector.reset();
    const cleanups = [...pendingCleanups];
    pendingCleanups.clear();
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
