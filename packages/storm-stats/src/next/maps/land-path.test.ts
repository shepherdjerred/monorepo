import { expect, test } from "vitest";
import { edgePath, fillPath, middle } from "./land-path.ts";

const two = [
  { x: 0, z: -1 },
  { x: 1, z: -1 },
];

test("chunks are squares of sixteen blocks", () => {
  expect(fillPath(two)).toBe("M0 -16h16v16h-16zM16 -16h16v16h-16z");
  expect(middle(two)).toEqual({ x: 16, z: -8 });
});

test("a side two chunks share is not part of the outline", () => {
  expect(edgePath(two)).toBe(
    "M0 -16h16M0 0h16M0 -16v16M16 -16h16M16 0h16M32 -16v16",
  );
});
