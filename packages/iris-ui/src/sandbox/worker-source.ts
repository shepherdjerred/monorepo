/**
 * Self-contained JS source run inside a dedicated zero-capability Web Worker
 * (used in both browser and Bun tests). Immediately strips ambient network and
 * storage globals before evaluating any model-authored widget program,
 * preserves `useState`/`usePlayback` hook slots across streaming revisions,
 * supports local function components + safe SVG primitives, and enforces
 * recursion/node caps.
 */
export const IRIS_SANDBOX_WORKER_SOURCE = `
"use strict";
for (const key of [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "importScripts",
  "indexedDB",
  "caches",
  "BroadcastChannel"
]) {
  try {
    Object.defineProperty(self, key, { value: undefined, writable: false, configurable: false });
  } catch {
    // Ignore non-configurable globals in strict worker environments.
  }
}

const SVG_ALIASES = {
  svg: "Svg",
  g: "SvgG",
  defs: "SvgDefs",
  linearGradient: "SvgLinearGradient",
  radialGradient: "SvgRadialGradient",
  stop: "SvgStop",
  marker: "SvgMarker",
  clipPath: "SvgClipPath",
  rect: "SvgRect",
  circle: "SvgCircle",
  ellipse: "SvgEllipse",
  line: "SvgLine",
  polyline: "SvgPolyline",
  polygon: "SvgPolygon",
  path: "SvgPath",
  text: "SvgText",
  tspan: "SvgTspan"
};

const ALLOWED = new Set([
  "Fragment","Box","Stack","Row","Grid","Card","Stage","Divider","Text","Heading","Badge","Metric","Callout","Legend",
  "Button","Slider","Toggle","Checkbox","Select","SegmentedControl","StepRail","PlaybackControls","TextInput","Tabs","TabPanel",
  "Accordion","Table","Chart","Math","Map","Progress","KeyValueList","Checklist","Timeline",
  "Svg","SvgG","SvgDefs","SvgLinearGradient","SvgRadialGradient","SvgStop","SvgMarker","SvgClipPath",
  "SvgRect","SvgCircle","SvgEllipse","SvgLine","SvgPolyline","SvgPolygon","SvgPath","SvgText","SvgTspan"
]);

const MAX_NODES = 1800;
const MAX_COMPONENT_DEPTH = 16;

const widgets = new Map();

function depsEqual(prev, next) {
  if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return false;
  }
  return true;
}

function advancePlaybackHooks(slot, dtSeconds) {
  const safeDt = Math.max(0, Math.min(0.25, Number(dtSeconds) || 0));
  for (const entry of slot.hookValues) {
    if (!entry || typeof entry !== "object" || entry.__irisPlayback !== true) continue;
    if (!entry.playing) continue;
    const nextTime = entry.time + safeDt * entry.speed;
    if (entry.duration !== null && nextTime >= entry.duration) {
      if (entry.loop) {
        entry.time = entry.duration > 0 ? nextTime % entry.duration : 0;
      } else {
        entry.time = entry.duration;
        entry.playing = false;
      }
    } else {
      entry.time = nextTime;
    }
  }
}

function renderSlot(widgetId, slot) {
  const handlers = new Map();
  let hookCursor = 0;
  let nodeCounter = 0;
  let componentDepth = 0;
  let activePlayback = null;

  const hooks = {
    useState(initial) {
      const idx = hookCursor++;
      if (idx >= slot.hookValues.length) {
        slot.hookValues[idx] = typeof initial === "function" ? initial() : initial;
      }
      const value = slot.hookValues[idx];
      const setValue = (next) => {
        const prev = slot.hookValues[idx];
        slot.hookValues[idx] = typeof next === "function" ? next(prev) : next;
      };
      return [value, setValue];
    },
    useMemo(factory, deps) {
      const idx = hookCursor++;
      const prev = slot.hookValues[idx];
      if (prev && prev.__irisMemo === true && depsEqual(prev.deps, deps)) {
        return prev.value;
      }
      const value = factory();
      slot.hookValues[idx] = { __irisMemo: true, deps: Array.isArray(deps) ? [...deps] : null, value };
      return value;
    },
    useCallback(fn, deps) {
      return hooks.useMemo(() => fn, deps);
    },
    usePlayback(opts) {
      const idx = hookCursor++;
      const cfg = opts && typeof opts === "object" ? opts : {};
      const defaultFps = Math.max(4, Math.min(24, Number(cfg.fps) || 20));
      const defaultDuration = typeof cfg.duration === "number" && cfg.duration > 0 ? cfg.duration : null;
      const defaultLoop = cfg.loop !== false;
      const defaultSpeed = typeof cfg.speed === "number" && cfg.speed > 0 ? cfg.speed : 1;
      if (idx >= slot.hookValues.length || !slot.hookValues[idx] || slot.hookValues[idx].__irisPlayback !== true) {
        const wantPlaying = Boolean(cfg.playing) && !slot.reducedMotion;
        slot.hookValues[idx] = {
          __irisPlayback: true,
          time: typeof cfg.initialTime === "number" ? cfg.initialTime : 0,
          playing: wantPlaying,
          fps: defaultFps,
          duration: defaultDuration,
          loop: defaultLoop,
          speed: defaultSpeed
        };
      }
      const state = slot.hookValues[idx];
      state.fps = defaultFps;
      state.duration = defaultDuration;
      state.loop = defaultLoop;
      if (state.playing) {
        if (activePlayback === null || state.fps > activePlayback.fps) {
          activePlayback = { active: true, fps: state.fps };
        }
      }
      return {
        time: state.time,
        playing: state.playing,
        speed: state.speed,
        duration: state.duration,
        play() { state.playing = true; },
        pause() { state.playing = false; },
        toggle() { state.playing = !state.playing; },
        reset() { state.time = 0; },
        setTime(t) {
          const v = Number(t);
          if (Number.isFinite(v)) {
            state.time = state.duration !== null ? Math.max(0, Math.min(state.duration, v)) : Math.max(0, v);
          }
        },
        setSpeed(s) {
          const v = Number(s);
          if (Number.isFinite(v) && v > 0 && v <= 8) state.speed = v;
        }
      };
    }
  };

  const iris = {
    theme: slot.theme || "light",
    reducedMotion: Boolean(slot.reducedMotion),
    send(text, payload) { slot.pendingActions.push({ kind: "send", text: String(text), ...(payload ? { payload } : {}) }); },
    copy(text) { slot.pendingActions.push({ kind: "copy", text: String(text) }); },
    persistState(patch) { slot.pendingActions.push({ kind: "persist_state", patch }); },
    requestApproval(approvalKind, summary, details) {
      slot.pendingActions.push({ kind: "request_approval", approvalKind, summary: String(summary), details: details || {} });
    }
  };

  const flattenChildren = (rawChildren) => {
    const out = [];
    const push = (c) => {
      if (c === null || c === undefined || typeof c === "boolean") return;
      if (Array.isArray(c)) { for (const x of c) push(x); return; }
      if (typeof c === "string" || typeof c === "number") { out.push(String(c)); return; }
      if (typeof c === "object" && typeof c.type === "string") out.push(c);
    };
    for (const c of rawChildren) push(c);
    return out;
  };

  const h = (type, rawProps, ...rawChildren) => {
    if (type === Math) type = "Math";
    else if (type === Map) type = "Map";
    const children = flattenChildren(rawChildren);
    if (typeof type === "function") {
      if (componentDepth >= MAX_COMPONENT_DEPTH) {
        throw new Error("Widget component nesting exceeded maximum depth");
      }
      componentDepth += 1;
      try {
        const mergedProps = rawProps && typeof rawProps === "object" ? { ...rawProps, children } : { children };
        return type(mergedProps);
      } finally {
        componentDepth -= 1;
      }
    }
    const mapped = typeof type === "string" && Object.prototype.hasOwnProperty.call(SVG_ALIASES, type) ? SVG_ALIASES[type] : type;
    if (typeof mapped !== "string" || !ALLOWED.has(mapped)) {
      throw new Error("Unsupported component <" + String(type) + ">");
    }
    nodeCounter += 1;
    if (nodeCounter > MAX_NODES) {
      throw new Error("Widget exceeded maximum node count (" + MAX_NODES + ")");
    }
    const id = rawProps && typeof rawProps.key === "string" ? rawProps.key : widgetId + "-n" + nodeCounter;
    const props = {};
    const events = [];
    if (rawProps && typeof rawProps === "object") {
      for (const [k, v] of Object.entries(rawProps)) {
        if (k === "key" || v === undefined) continue;
        if (typeof v === "function" && k.startsWith("on")) {
          handlers.set(id + ":" + k, v);
          events.push(k);
        } else {
          props[k] = v;
        }
      }
    }
    return {
      id,
      type: mapped,
      props,
      ...(events.length ? { events } : {}),
      ...(children.length ? { children } : {})
    };
  };

  const runner = new Function("h", "hooks", "iris", slot.compiledCode);
  const rawTree = runner(h, hooks, iris);
  const tree = rawTree && typeof rawTree === "object" && typeof rawTree.type === "string"
    ? rawTree
    : { id: widgetId + "-root", type: "Box", props: {}, children: rawTree == null ? [] : [String(rawTree)] };
  slot.handlers = handlers;
  const actions = slot.pendingActions.splice(0);
  return { tree, actions, playback: activePlayback || { active: false, fps: 20 } };
}

self.onmessage = (event) => {
  const msg = event.data;
  try {
    if (msg.type === "dispose") {
      widgets.delete(msg.widgetId);
      return;
    }
    if (msg.type === "load") {
      const slot = widgets.get(msg.widgetId) || {
        compiledCode: msg.compiledCode,
        hookValues: [],
        handlers: new Map(),
        pendingActions: [],
        theme: msg.theme || "light",
        reducedMotion: Boolean(msg.reducedMotion)
      };
      slot.compiledCode = msg.compiledCode;
      if (msg.theme) slot.theme = msg.theme;
      if (typeof msg.reducedMotion === "boolean") slot.reducedMotion = msg.reducedMotion;
      widgets.set(msg.widgetId, slot);
      const { tree, actions, playback } = renderSlot(msg.widgetId, slot);
      self.postMessage({ type: "rendered", requestId: msg.requestId, widgetId: msg.widgetId, tree, actions, playback });
      return;
    }
    if (msg.type === "reset") {
      const slot = widgets.get(msg.widgetId);
      if (!slot) throw new Error("Widget not loaded");
      slot.hookValues = [];
      const { tree, actions, playback } = renderSlot(msg.widgetId, slot);
      self.postMessage({ type: "rendered", requestId: msg.requestId, widgetId: msg.widgetId, tree, actions, playback });
      return;
    }
    if (msg.type === "env") {
      const slot = widgets.get(msg.widgetId);
      if (!slot) throw new Error("Widget not loaded");
      if (msg.theme) slot.theme = msg.theme;
      if (typeof msg.reducedMotion === "boolean") slot.reducedMotion = msg.reducedMotion;
      const { tree, actions, playback } = renderSlot(msg.widgetId, slot);
      self.postMessage({ type: "rendered", requestId: msg.requestId, widgetId: msg.widgetId, tree, actions, playback });
      return;
    }
    if (msg.type === "tick") {
      const slot = widgets.get(msg.widgetId);
      if (!slot) throw new Error("Widget not loaded");
      advancePlaybackHooks(slot, msg.dtSeconds);
      const { tree, actions, playback } = renderSlot(msg.widgetId, slot);
      self.postMessage({ type: "rendered", requestId: msg.requestId, widgetId: msg.widgetId, tree, actions, playback });
      return;
    }
    if (msg.type === "event") {
      const slot = widgets.get(msg.widgetId);
      if (!slot) throw new Error("Widget not loaded");
      const fn = slot.handlers.get(msg.handlerId);
      if (fn) fn(...(msg.args || []));
      const { tree, actions, playback } = renderSlot(msg.widgetId, slot);
      self.postMessage({ type: "rendered", requestId: msg.requestId, widgetId: msg.widgetId, tree, actions, playback });
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      requestId: msg.requestId,
      widgetId: msg.widgetId,
      error: err && err.message ? String(err.message) : "Widget runtime error"
    });
  }
};
`;
