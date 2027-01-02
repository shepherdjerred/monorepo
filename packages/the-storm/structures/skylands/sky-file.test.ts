import { expect, test } from "vitest";
import { decode, encode } from "./sky-file.ts";

/** A floor of four blocks with a lamp on it. */
const HEAD = ["sky1", "min -1 0 -1", "size 2 2 2", "clears 1", "-1 1 -1 2 1 2"];
const TAIL = [
  "palette 3",
  "minecraft:stone",
  "minecraft:air",
  "minecraft:lantern[hanging=false]",
  "0*4 1*3 2*1",
  "",
];
const PLAIN = [...HEAD, ...TAIL].join("\n");
const NAMED = [
  ...HEAD,
  "spots 2",
  "burrow-1 -1 1 -1",
  "start 0 1 -1",
  ...TAIL,
].join("\n");

test("a piece without named spots keeps the bytes it had before there were any", () => {
  const piece = decode(PLAIN);

  expect(piece.spots).toEqual([]);
  expect(encode(piece)).toBe(PLAIN);
});

test("named spots are read and written, and change nothing else", () => {
  const piece = decode(NAMED);

  expect(piece.spots).toEqual([
    { name: "burrow-1", x: -1, y: 1, z: -1 },
    { name: "start", x: 0, y: 1, z: -1 },
  ]);
  expect(encode(piece)).toBe(NAMED);
  expect(encode({ ...piece, spots: [] })).toBe(PLAIN);
});
