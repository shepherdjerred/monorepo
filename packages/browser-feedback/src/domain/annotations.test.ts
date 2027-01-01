import { describe, expect, test } from "vitest";
import {
  annotationReducer,
  createInitialAnnotationState,
  extractPinNotes,
  nextPinNumber,
  normalizeRectFromPoints,
} from "./annotations.ts";

describe("annotations", () => {
  test("numbers pins sequentially, renumbers on delete, and supports undo/redo", () => {
    let state = createInitialAnnotationState();
    state = annotationReducer(state, {
      type: "add",
      annotation: {
        id: "p1",
        type: "pin",
        number: nextPinNumber(state.items),
        x: 0.2,
        y: 0.3,
        color: "#dc2626",
        note: "Header misaligned",
      },
    });
    state = annotationReducer(state, {
      type: "add",
      annotation: {
        id: "p2",
        type: "pin",
        number: nextPinNumber(state.items),
        x: 0.6,
        y: 0.7,
        color: "#dc2626",
        note: "Button clipped",
      },
    });

    expect(extractPinNotes(state.items).map((p) => p.number)).toEqual([1, 2]);

    state = annotationReducer(state, { type: "delete", id: "p1" });
    expect(extractPinNotes(state.items)).toEqual([
      { id: "p2", number: 1, note: "Button clipped", color: "#dc2626" },
    ]);

    state = annotationReducer(state, { type: "undo" });
    expect(extractPinNotes(state.items).map((p) => p.id)).toEqual(["p1", "p2"]);

    state = annotationReducer(state, { type: "redo" });
    expect(extractPinNotes(state.items).map((p) => p.id)).toEqual(["p2"]);
  });

  test("clamps normalized rectangles across reversed drag directions", () => {
    const rect = normalizeRectFromPoints(
      { x: 0.8, y: 0.9 },
      { x: -0.2, y: 0.2 },
    );
    expect(rect).toEqual({
      x: 0,
      y: 0.2,
      width: 0.8,
      height: 0.7,
    });
  });
});
