import { describe, expect, test, vi } from "vitest";
import { opensSheet, type KeyLike } from "./rich-tooltip-external.ts";

function press(key: string, modifiers: Partial<KeyLike> = {}): KeyLike {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    ...modifiers,
  };
}

describe("opensSheet", () => {
  test("Enter and Space open the sheet from a trigger with no click of its own", () => {
    expect(opensSheet(press("Enter"), false)).toBe(true);
    expect(opensSheet(press(" "), false)).toBe(true);
  });

  test("other keys do not", () => {
    for (const key of ["ArrowRight", "ArrowDown", "Tab", "Escape", "a"]) {
      expect(opensSheet(press(key), false)).toBe(false);
    }
  });

  test("a link or button is left to its click, so the sheet opens once", () => {
    expect(opensSheet(press("Enter"), true)).toBe(false);
    expect(opensSheet(press(" "), true)).toBe(false);
  });

  test("a shortcut chord is not an activation", () => {
    expect(opensSheet(press("Enter", { metaKey: true }), false)).toBe(false);
    expect(opensSheet(press("Enter", { ctrlKey: true }), false)).toBe(false);
    expect(opensSheet(press(" ", { altKey: true }), false)).toBe(false);
  });
});
