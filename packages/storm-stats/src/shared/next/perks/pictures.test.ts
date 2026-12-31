import { expect, test } from "vitest";
import { itemPictureNames } from "@shepherdjerred/storm-theme/art";
import { PERK_PICTURES } from "./pictures.ts";
import { TRACKS_CATALOG } from "./tracks-catalog.ts";

test("everything a track level unlocks has a picture the theme draws", () => {
  const unlocks = TRACKS_CATALOG.tracks.flatMap(({ levels }) =>
    levels.flatMap((level) => level.unlocks),
  );
  expect(Object.keys(PERK_PICTURES.unlocks).toSorted()).toEqual(
    [...new Set(unlocks)].toSorted(),
  );
  expect(
    Object.values(PERK_PICTURES.unlocks).filter(
      (item) => !itemPictureNames.includes(item),
    ),
  ).toEqual([]);
});
