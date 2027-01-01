import type {
  Annotation,
  AnnotationTool,
  NormalizedPoint,
  NormalizedRect,
} from "./schemas.ts";

export const ANNOTATION_COLORS = [
  { id: "red", label: "Red", value: "#dc2626" },
  { id: "amber", label: "Amber", value: "#d97706" },
  { id: "emerald", label: "Green", value: "#176b4d" },
  { id: "blue", label: "Blue", value: "#2563eb" },
  { id: "ink", label: "Dark", value: "#18181b" },
] as const;

export const STROKE_WIDTHS = [2, 3, 5] as const;

export type AnnotationHistoryState = {
  readonly items: readonly Annotation[];
  readonly past: readonly (readonly Annotation[])[];
  readonly future: readonly (readonly Annotation[])[];
  readonly tool: AnnotationTool;
  readonly color: string;
  readonly strokeWidth: number;
  readonly selectedId: string | null;
};

export type AnnotationAction =
  | { readonly type: "add"; readonly annotation: Annotation }
  | {
      readonly type: "updatePinNote";
      readonly id: string;
      readonly note: string;
    }
  | { readonly type: "updateText"; readonly id: string; readonly text: string }
  | { readonly type: "delete"; readonly id: string }
  | { readonly type: "select"; readonly id: string | null }
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "clear" }
  | { readonly type: "setTool"; readonly tool: AnnotationTool }
  | { readonly type: "setColor"; readonly color: string }
  | { readonly type: "setStrokeWidth"; readonly strokeWidth: number };

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function normalizePoint(point: NormalizedPoint): NormalizedPoint {
  return { x: clampUnit(point.x), y: clampUnit(point.y) };
}

export function normalizeRectFromPoints(
  start: NormalizedPoint,
  end: NormalizedPoint,
): NormalizedRect {
  const x1 = clampUnit(start.x);
  const y1 = clampUnit(start.y);
  const x2 = clampUnit(end.x);
  const y2 = clampUnit(end.y);
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function nextPinNumber(items: readonly Annotation[]): number {
  let max = 0;
  for (const item of items) {
    if (item.type === "pin" && item.number > max) {
      max = item.number;
    }
  }
  return max + 1;
}

export function renumberPins(items: readonly Annotation[]): Annotation[] {
  let pinCounter = 0;
  return items.map((item) => {
    if (item.type !== "pin") return item;
    pinCounter += 1;
    return { ...item, number: pinCounter };
  });
}

export function createInitialAnnotationState(
  initialItems: readonly Annotation[] = [],
): AnnotationHistoryState {
  return {
    items: renumberPins(initialItems),
    past: [],
    future: [],
    tool: "pin",
    color: ANNOTATION_COLORS[0].value,
    strokeWidth: STROKE_WIDTHS[1],
    selectedId: null,
  };
}

function pushHistory(
  state: AnnotationHistoryState,
  nextItems: readonly Annotation[],
  selectedId: string | null = state.selectedId,
): AnnotationHistoryState {
  return {
    ...state,
    items: nextItems,
    past: [...state.past.slice(-49), state.items],
    future: [],
    selectedId,
  };
}

function updatePinNoteInState(
  state: AnnotationHistoryState,
  id: string,
  note: string,
): AnnotationHistoryState {
  const nextItems = state.items.map((item) =>
    item.type === "pin" && item.id === id ? { ...item, note } : item,
  );
  return { ...state, items: nextItems };
}

function updateTextInState(
  state: AnnotationHistoryState,
  id: string,
  text: string,
): AnnotationHistoryState {
  const nextItems = state.items.map((item) =>
    item.type === "text" && item.id === id ? { ...item, text } : item,
  );
  return { ...state, items: nextItems };
}

function deleteAnnotationInState(
  state: AnnotationHistoryState,
  id: string,
): AnnotationHistoryState {
  const filtered = state.items.filter((item) => item.id !== id);
  if (filtered.length === state.items.length) return state;
  return pushHistory(
    state,
    renumberPins(filtered),
    state.selectedId === id ? null : state.selectedId,
  );
}

function undoHistory(state: AnnotationHistoryState): AnnotationHistoryState {
  const previous = state.past.at(-1);
  if (previous === undefined) return state;
  return {
    ...state,
    items: previous,
    past: state.past.slice(0, -1),
    future: [state.items, ...state.future],
    selectedId: null,
  };
}

function redoHistory(state: AnnotationHistoryState): AnnotationHistoryState {
  const next = state.future[0];
  if (next === undefined) return state;
  return {
    ...state,
    items: next,
    past: [...state.past, state.items],
    future: state.future.slice(1),
    selectedId: null,
  };
}

export function annotationReducer(
  state: AnnotationHistoryState,
  action: AnnotationAction,
): AnnotationHistoryState {
  switch (action.type) {
    case "add": {
      return pushHistory(
        state,
        renumberPins([...state.items, action.annotation]),
        action.annotation.id,
      );
    }
    case "updatePinNote": {
      return updatePinNoteInState(state, action.id, action.note);
    }
    case "updateText": {
      return updateTextInState(state, action.id, action.text);
    }
    case "delete": {
      return deleteAnnotationInState(state, action.id);
    }
    case "select": {
      return { ...state, selectedId: action.id };
    }
    case "undo": {
      return undoHistory(state);
    }
    case "redo": {
      return redoHistory(state);
    }
    case "clear": {
      return state.items.length === 0 ? state : pushHistory(state, [], null);
    }
    case "setTool": {
      return { ...state, tool: action.tool };
    }
    case "setColor": {
      return { ...state, color: action.color };
    }
    case "setStrokeWidth": {
      return { ...state, strokeWidth: action.strokeWidth };
    }
  }
}

export type PinNoteSummary = {
  readonly id: string;
  readonly number: number;
  readonly note: string;
  readonly color: string;
};

export function extractPinNotes(
  items: readonly Annotation[],
): PinNoteSummary[] {
  const pins = items.flatMap((item) => (item.type === "pin" ? [item] : []));
  return pins
    .toSorted((left, right) => left.number - right.number)
    .map((pin) => ({
      id: pin.id,
      number: pin.number,
      note: pin.note,
      color: pin.color,
    }));
}
