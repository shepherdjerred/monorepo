import { expect, test } from "vitest";
import { iconNames, itemPictureNames } from "@shepherdjerred/storm-theme/art";
import { PERK_PICTURES } from "./pictures.ts";
import { SKILLS_CATALOG } from "./skills-catalog.ts";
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

test("every skill and everything it unlocks has a picture", () => {
  const ids = SKILLS_CATALOG.skills.flatMap(({ perks, abilities }) =>
    [...perks, ...abilities].map(({ id }) => id),
  );
  expect(Object.keys(PERK_PICTURES.perks).toSorted()).toEqual(ids.toSorted());
  expect(
    Object.values(PERK_PICTURES.perks).filter(
      (item) => !itemPictureNames.includes(item),
    ),
  ).toEqual([]);
  expect(
    SKILLS_CATALOG.skills.filter(
      ({ id }) => !iconNames.some((icon) => icon === id),
    ),
  ).toEqual([]);
});
