import { useEffect, type RefObject } from "react";
import { z } from "zod";

const DISMISS_MIN_DY_PX = 44;
const DISMISS_AXIS_RATIO = 1.35;
const COMPOSER_SELECTOR = ".iris-composer-dock, .iris-composer-box";
const COMPOSER_INPUT_ID = "iris-composer-input";

export type WakeLockSentinelLike = {
  readonly released?: boolean | undefined;
  readonly release: () => Promise<void>;
  readonly addEventListener?:
    | ((type: "release", listener: () => void) => void)
    | undefined;
  readonly removeEventListener?:
    | ((type: "release", listener: () => void) => void)
    | undefined;
};

export type WakeLockApiLike = {
  readonly request: (type: "screen") => Promise<WakeLockSentinelLike>;
};

export type VisibilityTargetLike = {
  readonly addEventListener: (
    type: "visibilitychange",
    listener: () => void,
  ) => void;
  readonly removeEventListener: (
    type: "visibilitychange",
    listener: () => void,
  ) => void;
};

export type ScreenWakeLockDeps = {
  readonly wakeLock?: WakeLockApiLike | null | undefined;
  readonly visibilityTarget?: VisibilityTargetLike | null | undefined;
  readonly isVisible?: (() => boolean) | undefined;
};

const WakeLockSentinelSchema = z.custom<WakeLockSentinelLike>(
  (val) =>
    typeof val === "object" &&
    val !== null &&
    typeof Reflect.get(val, "release") === "function",
);

const WakeLockApiSchema = z.custom<{
  readonly request: (type: "screen") => Promise<unknown>;
}>(
  (val) =>
    typeof val === "object" &&
    val !== null &&
    typeof Reflect.get(val, "request") === "function",
);

function readNavigatorWakeLock(): WakeLockApiLike | null {
  if (typeof navigator === "undefined") return null;
  const parsed = WakeLockApiSchema.safeParse(
    Reflect.get(navigator, "wakeLock"),
  );
  if (!parsed.success) return null;
  return {
    request: async (type) =>
      WakeLockSentinelSchema.parse(await parsed.data.request(type)),
  };
}

async function releaseSentinelSafely(
  sentinel: WakeLockSentinelLike | null,
): Promise<void> {
  if (sentinel === null || sentinel.released === true) return;
  try {
    await sentinel.release();
  } catch {
    // Ignore wake lock release races.
  }
}

export function createScreenWakeLockController(deps: ScreenWakeLockDeps = {}): {
  readonly setActive: (next: boolean) => void;
  readonly destroy: () => void;
} {
  const wakeLock =
    deps.wakeLock === undefined ? readNavigatorWakeLock() : deps.wakeLock;
  const visibilityTarget =
    deps.visibilityTarget === undefined
      ? typeof document === "undefined"
        ? null
        : document
      : deps.visibilityTarget;
  const isVisible =
    deps.isVisible ??
    (() =>
      typeof document === "undefined" ||
      document.visibilityState === "visible");

  let active = false;
  let disposed = false;
  let requestToken = 0;
  let sentinel: WakeLockSentinelLike | null = null;
  let detachRelease: (() => void) | null = null;

  const isStale = (token: number) =>
    !active || disposed || token !== requestToken;

  const clearSentinel = () => {
    detachRelease?.();
    detachRelease = null;
    const current = sentinel;
    sentinel = null;
    void releaseSentinelSafely(current);
  };

  const acquire = async () => {
    if (wakeLock === null || !active || disposed || !isVisible()) return;
    if (sentinel !== null && sentinel.released !== true) return;
    requestToken += 1;
    const token = requestToken;
    try {
      const next = await wakeLock.request("screen");
      if (isStale(token)) {
        void releaseSentinelSafely(next);
        return;
      }
      clearSentinel();
      sentinel = next;
      if (typeof next.addEventListener === "function") {
        const onRelease = () => {
          if (sentinel === next) {
            sentinel = null;
            detachRelease = null;
          }
        };
        next.addEventListener("release", onRelease);
        detachRelease = () => {
          next.removeEventListener?.("release", onRelease);
        };
      }
    } catch {
      // Swallow NotAllowedError and low-power mode rejections gracefully.
    }
  };

  const onVisibilityChange = () => {
    if (active && !disposed && isVisible()) void acquire();
  };

  visibilityTarget?.addEventListener("visibilitychange", onVisibilityChange);

  return {
    setActive: (next) => {
      if (disposed || next === active) return;
      active = next;
      if (active) {
        void acquire();
      } else {
        requestToken += 1;
        clearSentinel();
      }
    },
    destroy: () => {
      if (disposed) return;
      disposed = true;
      active = false;
      requestToken += 1;
      visibilityTarget?.removeEventListener(
        "visibilitychange",
        onVisibilityChange,
      );
      clearSentinel();
    },
  };
}

export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const controller = createScreenWakeLockController();
    controller.setActive(true);
    return () => {
      controller.destroy();
    };
  }, [active]);
}

type DragOrigin = {
  readonly x: number;
  readonly y: number;
  readonly source: "touch" | "pointer";
  readonly id: number;
};

type DismissDocLike = {
  readonly documentElement?:
    | { readonly dataset?: Record<string, string | undefined> | undefined }
    | undefined;
  readonly activeElement?:
    | {
        readonly id?: string | undefined;
        readonly blur?: (() => void) | undefined;
      }
    | null
    | undefined;
  readonly querySelector: (
    selector: string,
  ) => { readonly blur?: (() => void) | undefined } | null;
};

type EventHostLike = {
  readonly addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ) => void;
  readonly removeEventListener: (
    type: string,
    listener: (event: Event) => void,
  ) => void;
};

function isInsideComposer(target: EventTarget | null): boolean {
  if (typeof target !== "object" || target === null) return false;
  const closest: unknown = Reflect.get(target, "closest");
  return (
    typeof closest === "function" &&
    Reflect.apply(closest, target, [COMPOSER_SELECTOR]) !== null
  );
}

function isKeyboardOrComposerActive(doc: DismissDocLike): boolean {
  return (
    doc.documentElement?.dataset?.["keyboardOpen"] === "true" ||
    doc.activeElement?.id === COMPOSER_INPUT_ID
  );
}

function blurComposerInput(doc: DismissDocLike): void {
  if (
    doc.activeElement?.id === COMPOSER_INPUT_ID &&
    typeof doc.activeElement.blur === "function"
  ) {
    doc.activeElement.blur();
    return;
  }
  doc.querySelector(`#${COMPOSER_INPUT_ID}`)?.blur?.();
}

function readFirstTouch(event: Event): {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
} | null {
  const list: unknown = Reflect.get(event, "touches");
  if (typeof list !== "object" || list === null) return null;
  if (Reflect.get(list, "length") !== 1) return null;
  const first: unknown = Reflect.get(list, 0);
  if (typeof first !== "object" || first === null) return null;
  const x: unknown = Reflect.get(first, "clientX");
  const y: unknown = Reflect.get(first, "clientY");
  const id: unknown = Reflect.get(first, "identifier");
  if (typeof x !== "number" || typeof y !== "number") return null;
  return {
    identifier: typeof id === "number" ? id : 0,
    clientX: x,
    clientY: y,
  };
}

function readPointerCoords(event: Event): {
  readonly pointerType: string;
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
} | null {
  const pointerType: unknown = Reflect.get(event, "pointerType");
  const pointerId: unknown = Reflect.get(event, "pointerId");
  const clientX: unknown = Reflect.get(event, "clientX");
  const clientY: unknown = Reflect.get(event, "clientY");
  if (typeof clientX !== "number" || typeof clientY !== "number") return null;
  return {
    pointerType: typeof pointerType === "string" ? pointerType : "touch",
    pointerId: typeof pointerId === "number" ? pointerId : 0,
    clientX,
    clientY,
  };
}

export function attachTranscriptKeyboardDismiss(
  container: EventHostLike,
  doc: DismissDocLike = document,
): () => void {
  let origin: DragOrigin | null = null;
  const passiveOpts: AddEventListenerOptions = { passive: true };

  const maybeDismiss = (currentX: number, currentY: number) => {
    if (origin === null) return;
    const dy = currentY - origin.y;
    const dx = Math.abs(currentX - origin.x);
    if (dy <= DISMISS_MIN_DY_PX || dy <= dx * DISMISS_AXIS_RATIO) return;
    origin = null;
    if (isKeyboardOrComposerActive(doc)) blurComposerInput(doc);
  };

  const onTouchStart = (event: Event) => {
    const touch =
      isInsideComposer(event.target) || !isKeyboardOrComposerActive(doc)
        ? null
        : readFirstTouch(event);
    origin =
      touch === null
        ? null
        : {
            source: "touch",
            id: touch.identifier,
            x: touch.clientX,
            y: touch.clientY,
          };
  };

  const onTouchMove = (event: Event) => {
    if (origin?.source !== "touch") return;
    const touch = readFirstTouch(event);
    if (touch === null || touch.identifier !== origin.id) {
      origin = null;
      return;
    }
    maybeDismiss(touch.clientX, touch.clientY);
  };

  const onTouchEnd = () => {
    if (origin?.source === "touch") origin = null;
  };

  const onPointerDown = (event: Event) => {
    if (origin?.source === "touch") return;
    const ptr = readPointerCoords(event);
    if (ptr === null || ptr.pointerType === "mouse") return;
    if (isInsideComposer(event.target) || !isKeyboardOrComposerActive(doc)) {
      origin = null;
      return;
    }
    origin = {
      source: "pointer",
      id: ptr.pointerId,
      x: ptr.clientX,
      y: ptr.clientY,
    };
  };

  const onPointerMove = (event: Event) => {
    if (origin?.source !== "pointer") return;
    const ptr = readPointerCoords(event);
    if (ptr === null || ptr.pointerId !== origin.id) return;
    maybeDismiss(ptr.clientX, ptr.clientY);
  };

  const onPointerEnd = (event: Event) => {
    if (origin?.source !== "pointer") return;
    const ptr = readPointerCoords(event);
    if (ptr === null || ptr.pointerId === origin.id) origin = null;
  };

  const listeners: readonly [string, (event: Event) => void][] = [
    ["touchstart", onTouchStart],
    ["touchmove", onTouchMove],
    ["touchend", onTouchEnd],
    ["touchcancel", onTouchEnd],
    ["pointerdown", onPointerDown],
    ["pointermove", onPointerMove],
    ["pointerup", onPointerEnd],
    ["pointercancel", onPointerEnd],
  ];
  for (const [type, fn] of listeners) {
    container.addEventListener(type, fn, passiveOpts);
  }
  return () => {
    origin = null;
    for (const [type, fn] of listeners) {
      container.removeEventListener(type, fn);
    }
  };
}

export function useTranscriptKeyboardDismiss(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const container = containerRef.current;
    if (container === null) return;
    return attachTranscriptKeyboardDismiss(container, document);
  }, [containerRef, enabled]);
}
