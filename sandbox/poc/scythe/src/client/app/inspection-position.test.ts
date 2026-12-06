import { describe, expect, it } from "vitest";
import { cursorAxisPosition } from "./inspection-position.ts";

describe("cursor tooltip placement", () => {
  it("places each axis forward by default and flips only the axis that has run out of space", () => {
    expect(cursorAxisPosition(100, 200, 800)).toBe(118);
    expect(cursorAxisPosition(700, 200, 800)).toBe(482);
    expect(cursorAxisPosition(500, 100, 800)).toBe(518);
  });

  it("clamps to the side with more room if neither direction fits or the viewport shrinks", () => {
    expect(cursorAxisPosition(140, 220, 320)).toBe(94);
    expect(cursorAxisPosition(170, 220, 320)).toBe(6);
    expect(cursorAxisPosition(700, 220, 320)).toBe(94);
  });
});
