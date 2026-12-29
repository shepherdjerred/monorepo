import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

type PE = ReactPointerEvent<HTMLElement>;
type Pt = { x: number; y: number };
type View = { scale: number; tx: number; ty: number };
type State = View & { interacting: boolean };
type Mode = "pending" | "handle" | "pan" | "dismiss";
type Opts = {
  readonly open: boolean;
  readonly src: string;
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly onClose: () => void;
};
type Single = {
  id: number;
  start: Pt;
  base: Pt;
  ly: number;
  lt: number;
  vy: number;
  move: number;
  mode: Mode;
};
type Ctx = {
  readonly optsRef: RefObject<Opts>;
  pointers: Map<number, Pt>;
  set: (next: State) => void;
  pinch: { dist: number; mid: Pt; base: View } | null;
  single: Single | null;
  lastTap: (Pt & { t: number }) | null;
  hadMulti: boolean;
  view: View;
};

const ZERO: View = { scale: 1, tx: 0, ty: 0 };
const IDLE: State = { ...ZERO, interacting: false };
const EMPTY = {
  pinch: null,
  single: null,
  lastTap: null,
  hadMulti: false,
  view: ZERO,
} as const;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);
const ts = (e: PE) => (e.timeStamp > 0 ? e.timeStamp : performance.now());

function clampView(stage: HTMLDivElement | null, v: View): View {
  const r = stage?.getBoundingClientRect();
  if (r === undefined || v.scale <= 1) return { scale: v.scale, tx: 0, ty: 0 };
  const mx = ((v.scale - 1) * r.width) / 2;
  const my = ((v.scale - 1) * r.height) / 2;
  return { scale: v.scale, tx: clamp(v.tx, -mx, mx), ty: clamp(v.ty, -my, my) };
}

function setDrag(dialog: HTMLDialogElement | null, dy: number | null) {
  if (dialog === null) return;
  const s = dialog.style;
  if (dy === null) {
    delete dialog.dataset["dragging"];
    s.removeProperty("--sheet-drag-y");
    s.removeProperty("--sheet-drag-progress");
    return;
  }
  const y = Math.max(0, dy);
  dialog.dataset["dragging"] = "true";
  s.setProperty("--sheet-drag-y", `${String(Math.round(y))}px`);
  s.setProperty("--sheet-drag-progress", String(Math.min(1, y / 220)));
}

function setCapture(el: HTMLElement, id: number, on: boolean) {
  try {
    if (on) el.setPointerCapture(id);
    else if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
  } catch {
    // Synthetic pointer events cannot be captured.
  }
}

const newSingle = (id: number, p: Pt, base: View, mode: Mode): Single => ({
  id,
  start: p,
  base: { x: base.tx, y: base.ty },
  ly: p.y,
  lt: 0,
  vy: 0,
  move: 0,
  mode,
});

function updatePinch(c: Ctx, a: Pt, b: Pt) {
  const d = Math.max(1, dist(a, b));
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const o = (c.pinch ??= { base: c.view, dist: d, mid });
  const scale = clamp(o.base.scale * (d / o.dist), 1, 4);
  const st = c.optsRef.current.stageRef.current;
  const r = st?.getBoundingClientRect();
  const cx = r === undefined ? 0 : r.left + r.width / 2;
  const cy = r === undefined ? 0 : r.top + r.height / 2;
  const k = scale / o.base.scale;
  const tx = mid.x - cx - (o.mid.x - cx - o.base.tx) * k;
  const ty = mid.y - cy - (o.mid.y - cy - o.base.ty) * k;
  c.set({ ...clampView(st, { scale, tx, ty }), interacting: true });
}

function onDown(c: Ctx, e: PE) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const isHandle = e.currentTarget !== c.optsRef.current.stageRef.current;
  const el = e.target;
  const onBtn = el instanceof Element && el.closest("button, a") !== null;
  if (isHandle && (onBtn || c.pointers.size > 0)) return;
  if (!isHandle) setCapture(e.currentTarget, e.pointerId, true);
  const pt = { x: e.clientX, y: e.clientY };
  c.pointers.set(e.pointerId, pt);
  if (c.pointers.size === 1) {
    const mode: Mode = isHandle
      ? "handle"
      : c.view.scale > 1.05
        ? "pan"
        : "pending";
    Object.assign(c, { hadMulti: false, pinch: null });
    c.single = { ...newSingle(e.pointerId, pt, c.view, mode), lt: ts(e) };
    return;
  }
  Object.assign(c, { hadMulti: true, single: null, lastTap: null });
  setDrag(c.optsRef.current.dialogRef.current, null);
  const [a, b] = c.pointers.values();
  if (a !== undefined && b !== undefined && c.pointers.size === 2)
    updatePinch(c, a, b);
}

function moveSingle(c: Ctx, s: Single, e: PE) {
  const dx = e.clientX - s.start.x;
  const dy = e.clientY - s.start.y;
  s.move = Math.max(s.move, Math.hypot(dx, dy));
  if (s.mode === "pan") {
    if (s.move < 3) return;
    const v = { scale: c.view.scale, tx: s.base.x + dx, ty: s.base.y + dy };
    c.set({
      ...clampView(c.optsRef.current.stageRef.current, v),
      interacting: true,
    });
    return;
  }
  const unzoomed = !c.hadMulti && c.view.scale <= 1.05;
  const ok = s.mode === "handle" || (s.mode === "pending" && unzoomed);
  if (ok && dy > 8 && dy > Math.abs(dx) * 1.15) {
    if (s.mode === "handle") setCapture(e.currentTarget, e.pointerId, true);
    s.mode = "dismiss";
    c.set({ ...c.view, interacting: true });
  }
  if (s.mode !== "dismiss") return;
  const now = ts(e);
  if (now > s.lt) {
    s.vy = (e.clientY - s.ly) / (now - s.lt);
    s.ly = e.clientY;
    s.lt = now;
  }
  setDrag(c.optsRef.current.dialogRef.current, dy);
}

function onMove(c: Ctx, e: PE) {
  if (!c.pointers.has(e.pointerId)) return;
  c.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const [a, b] = c.pointers.values();
  const pinching = a !== undefined && b !== undefined && c.pointers.size === 2;
  if (pinching && c.single?.mode !== "handle") updatePinch(c, a, b);
  else if (c.pointers.size === 1 && c.single?.id === e.pointerId)
    moveSingle(c, c.single, e);
}

function onTap(c: Ctx, e: PE, now: number) {
  const p = c.lastTap;
  const pt = { x: e.clientX, y: e.clientY };
  if (p === null || now - p.t > 300 || dist(pt, p) >= 28) {
    c.lastTap = { t: now, ...pt };
    return;
  }
  c.lastTap = null;
  if (c.view.scale > 1.05) c.set(IDLE);
  else {
    const st = c.optsRef.current.stageRef.current;
    const r = st?.getBoundingClientRect();
    const tx = r === undefined ? 0 : -(pt.x - (r.left + r.width / 2)) * 1.25;
    const ty = r === undefined ? 0 : -(pt.y - (r.top + r.height / 2)) * 1.25;
    c.set({ ...clampView(st, { scale: 2.25, tx, ty }), interacting: false });
  }
}

function finishSingle(c: Ctx, e: PE, cancelled: boolean, now: number) {
  const { single: s, hadMulti } = c;
  Object.assign(c, { single: null, pinch: null, hadMulti: false });
  c.set({ ...c.view, interacting: false });
  if (s === null || s.id !== e.pointerId) return;
  if (s.mode === "dismiss") {
    setDrag(c.optsRef.current.dialogRef.current, null);
    const dy = e.clientY - s.start.y;
    const vy = now - s.lt > 120 ? 0 : s.vy;
    if (!cancelled && (dy >= 90 || vy >= 0.55)) c.optsRef.current.onClose();
    return;
  }
  if (!cancelled && !hadMulti && s.mode !== "handle" && s.move < 10)
    onTap(c, e, now);
}

function onEnd(c: Ctx, e: PE, cancelled: boolean) {
  if (!c.pointers.has(e.pointerId)) return;
  setCapture(e.currentTarget, e.pointerId, false);
  const prev = c.pointers.size;
  c.pointers.delete(e.pointerId);
  const now = ts(e);
  if (prev >= 2 && c.pointers.size < 2) {
    c.pinch = null;
    if (c.view.scale < 1.08) c.set(IDLE);
    const [rem] = c.pointers.entries();
    if (rem !== undefined) {
      const m: Mode = c.view.scale > 1.05 ? "pan" : "pending";
      c.single = { ...newSingle(rem[0], rem[1], c.view, m), lt: now, move: 10 };
      return;
    }
  }
  if (c.pointers.size === 0) finishSingle(c, e, cancelled, now);
}

export function useLightboxGestures(opts: Opts) {
  const sessionKey = `${String(opts.open)}\0${opts.src}`;
  const [zoomState, setZoomState] = useState<{
    readonly key: string;
    readonly state: State;
  }>({ key: sessionKey, state: IDLE });
  const state = zoomState.key === sessionKey ? zoomState.state : IDLE;
  const optsRef = useLatestRef(opts);
  const sessionKeyRef = useLatestRef(sessionKey);
  const set = useCallback(
    (next: State) => {
      ctxRef.current.view = { scale: next.scale, tx: next.tx, ty: next.ty };
      setZoomState({ key: sessionKeyRef.current, state: next });
    },
    [sessionKeyRef],
  );
  const ctxRef = useRef<Ctx>({ optsRef, pointers: new Map(), set, ...EMPTY });
  const resetZoom = useCallback(() => {
    const c = ctxRef.current;
    c.pointers.clear();
    Object.assign(c, EMPTY);
    setZoomState({ key: sessionKeyRef.current, state: IDLE });
    setDrag(optsRef.current.dialogRef.current, null);
  }, [optsRef, sessionKeyRef]);
  useEffect(() => {
    const c = ctxRef.current;
    c.pointers.clear();
    Object.assign(c, EMPTY);
    setDrag(opts.dialogRef.current, null);
    return () => {
      setDrag(opts.dialogRef.current, null);
    };
  }, [opts.open, opts.src, opts.dialogRef]);
  const toggleZoom = useCallback(() => {
    const v =
      ctxRef.current.view.scale > 1.05 ? ZERO : { scale: 2.25, tx: 0, ty: 0 };
    set({ ...v, interacting: false });
  }, [set]);
  const stagePointerProps = useMemo(
    () => ({
      onPointerDown: (e: PE) => {
        onDown(ctxRef.current, e);
      },
      onPointerMove: (e: PE) => {
        onMove(ctxRef.current, e);
      },
      onPointerUp: (e: PE) => {
        onEnd(ctxRef.current, e, false);
      },
      onPointerCancel: (e: PE) => {
        onEnd(ctxRef.current, e, true);
      },
    }),
    [],
  );
  return { ...state, toggleZoom, resetZoom, stagePointerProps };
}
