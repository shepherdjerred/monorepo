import {
  resolveActiveBranch,
  type ActiveBranchEntry,
} from "@shepherdjerred/iris-protocol/branch";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
  type TouchEvent,
  type WheelEvent,
} from "react";
import { announceStatus } from "#src/sync/announcer.ts";

const BOTTOM_PX = 180;
const REATTACH_PX = 24;
const SEND_SMOOTH_LOCK_MS = 320;
const JUMP_HIGHLIGHT_MS = 1800;
export const VIRTUALIZE_AT = 40;
const INTERACTIVE =
  "button, a, input, textarea, select, summary, details, [role='button']";

type Point = { readonly x: number; readonly y: number };
type ScrollState = {
  detached: boolean;
  jumping: boolean;
  prevLen: number;
  touchY: number | null;
  ptr: Point | null;
  raf: number;
  jumpRaf: number;
  jumpTimer: ReturnType<typeof setTimeout> | null;
  lockUntil: number;
  lockTimer: ReturnType<typeof setTimeout> | null;
  lockCleanup: (() => void) | null;
  pendingSnap: boolean;
};

export function prefersReducedMotion(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
const stableBranchEntryCache = new WeakMap<IrisMessage, ActiveBranchEntry>();
export function useStableBranchEntries(
  messages: readonly IrisMessage[],
  selected: Readonly<Record<string, string>>,
): readonly ActiveBranchEntry[] {
  return useMemo(
    () =>
      resolveActiveBranch(messages, selected).map((e) => {
        const p = stableBranchEntryCache.get(e.message);
        if (
          p?.siblingIndex === e.siblingIndex &&
          p.siblingCount === e.siblingCount &&
          p.siblingIds.join("\0") === e.siblingIds.join("\0")
        )
          return p;
        stableBranchEntryCache.set(e.message, e);
        return e;
      }),
    [messages, selected],
  );
}
function isKeyboardOpenEvent(e: Event): boolean {
  const d: unknown = Reflect.get(e, "detail");
  return typeof d === "object" && d !== null && Reflect.get(d, "open") === true;
}
function dismissKeyboardIfTap(p: Point, e: PointerEvent<HTMLDivElement>): void {
  if (document.documentElement.dataset["keyboardOpen"] !== "true") return;
  if (Math.hypot(e.clientX - p.x, e.clientY - p.y) >= 8) return;
  if (e.target instanceof Element && e.target.closest(INTERACTIVE) !== null)
    return;
  if ((globalThis.getSelection()?.toString() ?? "") !== "") return;
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)
    el.blur();
}
function snapScroll(el: HTMLDivElement | null, detached: boolean): void {
  if (el !== null && !detached) el.scrollTop = el.scrollHeight;
}
function resetSmoothLock(st: ScrollState): void {
  st.lockUntil = 0;
  st.pendingSnap = false;
  if (st.lockTimer !== null) globalThis.clearTimeout(st.lockTimer);
  st.lockTimer = null;
  st.lockCleanup?.();
  st.lockCleanup = null;
}
function scrollTargetInContainer(
  el: HTMLElement,
  target: HTMLElement,
  center: boolean,
): void {
  const t = target.getBoundingClientRect();
  const offset = center ? Math.max(0, (el.clientHeight - t.height) / 2) : 0;
  const top = Math.max(
    0,
    el.scrollTop + t.top - el.getBoundingClientRect().top - offset,
  );
  el.scrollTo({ top, behavior: prefersReducedMotion() ? "instant" : "smooth" });
}
function scrollUserMessageIntoView(
  el: HTMLDivElement,
  messageId: string,
  st: ScrollState,
  scheduleSnap: () => void,
): void {
  const target = el.querySelector<HTMLElement>(
    `[data-msg-id="${CSS.escape(messageId)}"]`,
  );
  if (target === null) return;
  const reduced = prefersReducedMotion();
  if (!reduced) {
    resetSmoothLock(st);
    st.lockUntil = Date.now() + SEND_SMOOTH_LOCK_MS;
    const settle = () => {
      const snap = st.pendingSnap;
      resetSmoothLock(st);
      if (snap) scheduleSnap();
    };
    el.addEventListener("scrollend", settle, { once: true });
    st.lockCleanup = () => {
      el.removeEventListener("scrollend", settle);
    };
    st.lockTimer = globalThis.setTimeout(settle, SEND_SMOOTH_LOCK_MS);
  }
  scrollTargetInContainer(el, target, false);
}
function runVirtualConverge(
  scrollRef: RefObject<HTMLDivElement | null>,
  scrollToEndRef: RefObject<(() => void) | null>,
  st: ScrollState,
  onDone: () => void,
): void {
  let stable = 0;
  let tries = 0;
  const step = () => {
    const el = scrollRef.current;
    if (el === null || !st.jumping) {
      onDone();
      return;
    }
    scrollToEndRef.current?.();
    el.scrollTop = el.scrollHeight;
    stable =
      el.scrollHeight - el.scrollTop - el.clientHeight <= 4 ? stable + 1 : 0;
    tries += 1;
    if (stable >= 3 || tries >= 24) {
      onDone();
      return;
    }
    st.jumpRaf = requestAnimationFrame(step);
  };
  st.jumpRaf = requestAnimationFrame(step);
}
function useScrollHandlers(
  scrollRef: RefObject<HTMLDivElement | null>,
  stateRef: RefObject<ScrollState>,
  cancelJump: () => void,
  setDetachedSync: (next: boolean) => void,
) {
  return useMemo(
    () => ({
      onScroll: () => {
        const el = scrollRef.current;
        if (el === null) return;
        const st = stateRef.current;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (dist <= REATTACH_PX) setDetachedSync(false);
        else if (!st.jumping && Date.now() >= st.lockUntil && dist > BOTTOM_PX)
          setDetachedSync(true);
      },
      onWheel: (e: WheelEvent<HTMLDivElement>) => {
        if (e.deltaY >= 0) return;
        cancelJump();
        setDetachedSync(true);
      },
      onTouchStart: (e: TouchEvent<HTMLDivElement>) => {
        stateRef.current.touchY = e.touches[0]?.clientY ?? null;
      },
      onTouchMove: (e: TouchEvent<HTMLDivElement>) => {
        const sy = stateRef.current.touchY;
        const cy = e.touches[0]?.clientY;
        if (sy === null || cy === undefined || cy <= sy + 6) return;
        cancelJump();
        setDetachedSync(true);
      },
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        stateRef.current.ptr =
          e.pointerType === "mouse" ? null : { x: e.clientX, y: e.clientY };
      },
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
        const start = stateRef.current.ptr;
        stateRef.current.ptr = null;
        if (start !== null) dismissKeyboardIfTap(start, e);
      },
    }),
    [cancelJump, scrollRef, setDetachedSync, stateRef],
  );
}
export function useMessageJump(
  containerRef: RefObject<HTMLElement | null>,
  jumpKey: string | null,
): string | null {
  const [activeId, setActiveId] = useState<string | null>(null);
  const lastRef = useRef<string | null>(null);
  useEffect(() => {
    if (jumpKey === null || lastRef.current === jumpKey) {
      if (jumpKey === null) lastRef.current = null;
      return;
    }
    lastRef.current = jumpKey;
    const msgId = jumpKey.slice(jumpKey.indexOf("\0") + 1);
    const container = containerRef.current;
    const target = container?.querySelector<HTMLElement>(
      `[data-msg-id="${CSS.escape(msgId)}"]`,
    );
    const scroller =
      target?.closest<HTMLElement>(".iris-transcript-scroll") ?? container;
    if (scroller && target) scrollTargetInContainer(scroller, target, true);
    setActiveId(msgId);
    announceStatus("Jumped to message.");
    const timer = setTimeout(() => {
      setActiveId(null);
    }, JUMP_HIGHLIGHT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [containerRef, jumpKey]);
  return activeId;
}
export function useTranscriptScroll(opts: {
  readonly entries: readonly ActiveBranchEntry[];
  readonly sessionKind: "home" | "topic";
  readonly highlightIndex: number;
  readonly isStreaming: boolean;
  readonly hasStatusIndicator: boolean;
  readonly isVirtualized?: boolean;
}) {
  const { entries, sessionKind, highlightIndex, isStreaming } = opts;
  const isVirtualized = opts.isVirtualized ?? entries.length > VIRTUALIZE_AT;
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const scrollToEndRef = useRef<(() => void) | null>(null);
  const [detached, setDetached] = useState(false);
  const stateRef = useRef<ScrollState>({
    detached: false,
    jumping: false,
    prevLen: 0,
    touchY: null,
    ptr: null,
    raf: 0,
    jumpRaf: 0,
    jumpTimer: null,
    lockUntil: 0,
    lockTimer: null,
    lockCleanup: null,
    pendingSnap: false,
  });
  const setDetachedSync = useCallback((next: boolean) => {
    if (stateRef.current.detached === next) return;
    stateRef.current.detached = next;
    setDetached(next);
  }, []);
  const cancelJump = useCallback(() => {
    const st = stateRef.current;
    st.jumping = false;
    resetSmoothLock(st);
    cancelAnimationFrame(st.jumpRaf);
    st.jumpRaf = 0;
    if (st.jumpTimer !== null) globalThis.clearTimeout(st.jumpTimer);
    st.jumpTimer = null;
  }, []);
  const convergeBottom = useCallback(() => {
    cancelJump();
    stateRef.current.jumping = true;
    runVirtualConverge(scrollRef, scrollToEndRef, stateRef.current, cancelJump);
  }, [cancelJump]);
  const scheduleSnap = useCallback(() => {
    const st = stateRef.current;
    if (st.detached) return;
    if (Date.now() < st.lockUntil) {
      st.pendingSnap = true;
      return;
    }
    if (st.raf !== 0) return;
    st.raf = requestAnimationFrame(() => {
      st.raf = 0;
      if (Date.now() < st.lockUntil) st.pendingSnap = true;
      else snapScroll(scrollRef.current, st.detached);
    });
  }, []);
  const scrollToBottom = useCallback(() => {
    cancelJump();
    setDetachedSync(false);
    const el = scrollRef.current;
    if (el === null) return;
    if (isVirtualized) {
      convergeBottom();
      return;
    }
    const st = stateRef.current;
    st.jumping = true;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: prefersReducedMotion() ? "instant" : "smooth",
    });
    const finish = () => {
      snapScroll(scrollRef.current, !st.jumping);
      cancelJump();
    };
    el.addEventListener("scrollend", finish, { once: true });
    st.jumpTimer = globalThis.setTimeout(finish, 750);
  }, [cancelJump, convergeBottom, isVirtualized, setDetachedSync]);
  useEffect(() => {
    if (highlightIndex < 0) return;
    cancelJump();
    setDetachedSync(true);
  }, [cancelJump, highlightIndex, setDetachedSync]);
  useEffect(() => {
    const st = stateRef.current;
    const onKey = (e: Event) => {
      if (isKeyboardOpenEvent(e)) scheduleSnap();
    };
    globalThis.addEventListener("iris:keyboard-state", onKey);
    return () => {
      cancelJump();
      cancelAnimationFrame(st.raf);
      st.raf = 0;
      globalThis.removeEventListener("iris:keyboard-state", onKey);
    };
  }, [cancelJump, scheduleSnap]);
  useEffect(() => {
    if (!isStreaming) return;
    const inner = innerRef.current;
    if (inner === null || typeof ResizeObserver === "undefined") return;
    let prevH = inner.getBoundingClientRect().height;
    const obs = new ResizeObserver(() => {
      const h = inner.getBoundingClientRect().height;
      if (h > prevH) scheduleSnap();
      prevH = h;
    });
    obs.observe(inner);
    return () => {
      obs.disconnect();
    };
  }, [isStreaming, scheduleSnap]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const st = stateRef.current;
    const prevLen = st.prevLen;
    st.prevLen = entries.length;
    if (entries.length <= prevLen || highlightIndex >= 0) return;
    const latest = entries.at(-1)?.message;
    if (latest?.role === "user") {
      setDetachedSync(false);
      if (sessionKind === "topic") {
        scrollUserMessageIntoView(el, latest.id, st, scheduleSnap);
        return;
      }
    }
    if (prevLen === 0) {
      if (isVirtualized) convergeBottom();
      else snapScroll(el, st.detached);
      return;
    }
    scheduleSnap();
  }, [
    convergeBottom,
    entries,
    highlightIndex,
    isVirtualized,
    scheduleSnap,
    sessionKind,
    setDetachedSync,
  ]);
  useEffect(() => {
    if (opts.hasStatusIndicator) scheduleSnap();
  }, [opts.hasStatusIndicator, scheduleSnap]);
  return {
    scrollRef,
    innerRef,
    scrollToEndRef,
    detached,
    scrollToBottom,
    scrollHandlers: useScrollHandlers(
      scrollRef,
      stateRef,
      cancelJump,
      setDetachedSync,
    ),
  };
}
