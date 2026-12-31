import { expect, test } from "vitest";
import { shownPlaces } from "./shown-places.ts";

/** `people` players with `active` time each in a place. */
function place(name: string, people: number, active: number) {
  return Array.from({ length: people }, (_, index) => ({
    uuid: `${name}-${String(index)}`,
    place: name,
    active,
  }));
}

const shown = (...rows: ReturnType<typeof place>[]) =>
  shownPlaces(rows.flat(), (row) => row.place).map(({ key }) => key);

test("a place needs five people", () => {
  expect(shown(place("a", 5, 10))).toEqual(["a"]);
  expect(shown(place("a", 4, 10))).toEqual([]);
});

test("a lone hidden place takes the next smallest with it", () => {
  expect(
    shown(place("big", 6, 30), place("mid", 5, 20), place("low", 4, 90)),
  ).toEqual(["big"]);
});

test("two hidden places with enough people between them hide no third", () => {
  expect(
    shown(place("big", 6, 30), place("x", 4, 1), place("y", 1, 1)),
  ).toEqual(["big"]);
});

test("time that isn't above zero is nobody", () => {
  expect(shown(place("big", 6, 30), place("idle", 3, 0))).toEqual(["big"]);
});
