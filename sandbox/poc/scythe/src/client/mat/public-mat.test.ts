import { expect, it } from "vitest";
import { pawnSection } from "./public-mat.ts";

it("locates the active, overlapping and waiting players' pawns independently", () => {
  const turn = {
    activeSeat: 0,
    selectedSectionIndex: "factory",
    overlapPriorSeat: 1,
    overlapPriorSectionIndex: 2,
  } as const;
  expect(pawnSection(turn, { seatIndex: 0, lastSectionIndex: 0 })).toBe(
    "factory",
  );
  expect(pawnSection(turn, { seatIndex: 1, lastSectionIndex: 1 })).toBe(2);
  expect(pawnSection(turn, { seatIndex: 2, lastSectionIndex: 3 })).toBe(3);
  expect(pawnSection(turn, { seatIndex: 2, lastSectionIndex: -1 })).toBe(
    "factory",
  );
  expect(
    pawnSection(
      { ...turn, selectedSectionIndex: null },
      { seatIndex: 0, lastSectionIndex: 1 },
    ),
  ).toBe(1);
});
