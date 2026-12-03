import { describe, expect, test } from "vitest";
import { builtItems } from "#src/components/match-story/match-build.ts";
import {
  viewerOf,
  type DetailParticipant,
  type StoryParticipant,
} from "#src/components/match-story/match-model.ts";
import {
  matchDetailFixture,
  matchStoryFixture,
} from "#src/components/match-story/match-page.fixture.ts";

type Step = NonNullable<StoryParticipant["buildOrder"]>[number];

const BERSERKERS_GREAVES = 3006;
const SORCERERS_SHOES = 3020;
const MALIGNANCE = 3118;
const SHADOWFLAME = 4645;
const RABADONS = 3089;
const WORLD_ATLAS = 3865;
const RUNIC_COMPASS = 3866;
const HEALTH_POTION = 2003;
const STEALTH_WARD = 3340;

function step(itemId: number, minute: number, soldAtMs: number | null = null) {
  return {
    itemId,
    timestampMs: minute * 60_000,
    minute,
    tier: "legendary",
    soldAtMs,
  } satisfies Step;
}

/** The fixture's viewer holding exactly `itemIds` at the end of the game. */
function viewerHolding(itemIds: number[]): DetailParticipant {
  const viewer = viewerOf(matchDetailFixture().match);
  return { ...viewer, loadout: { ...viewer.loadout, itemIds } };
}

function storyWith(steps: Step[] | null): StoryParticipant {
  const story = matchStoryFixture().participants.find(
    (participant) => participant.selectedPlayer,
  );
  if (story === undefined) throw new Error("Fixture has no viewer story");
  return { ...story, buildOrder: steps };
}

function names(viewer: DetailParticipant, story: StoryParticipant | undefined) {
  return builtItems(viewer, story).items.map((item) => item.label);
}

describe("the viewer's build", () => {
  test("a boot upgrade replaces the boots it came from", () => {
    const viewer = viewerHolding([SORCERERS_SHOES, MALIGNANCE, 0, 0, 0, 0, 0]);
    const story = storyWith([
      step(BERSERKERS_GREAVES, 5),
      step(MALIGNANCE, 11),
      step(SORCERERS_SHOES, 17),
    ]);
    const built = builtItems(viewer, story);
    expect(built.items.map((item) => item.label)).toEqual([
      "Malignance",
      "Sorcerer's Shoes",
    ]);
    expect(built.sequence).toBe(true);
  });

  test("an item the game granted follows the purchases", () => {
    const viewer = viewerHolding([RUNIC_COMPASS, MALIGNANCE, SHADOWFLAME]);
    const story = storyWith([
      step(WORLD_ATLAS, 0),
      step(MALIGNANCE, 11),
      step(SHADOWFLAME, 17),
    ]);
    expect(names(viewer, story)).toEqual([
      "Malignance",
      "Shadowflame",
      "Runic Compass",
    ]);
  });

  test("keeps purchase order, not slot order", () => {
    const viewer = viewerHolding([RABADONS, SHADOWFLAME, MALIGNANCE]);
    const story = storyWith([
      step(MALIGNANCE, 11),
      step(SHADOWFLAME, 17),
      step(RABADONS, 23),
    ]);
    expect(names(viewer, story)).toEqual([
      "Malignance",
      "Shadowflame",
      "Rabadon's Deathcap",
    ]);
  });

  test("drops a sold item, and a second copy bought later stays", () => {
    const viewer = viewerHolding([MALIGNANCE]);
    const story = storyWith([
      step(MALIGNANCE, 11, 15 * 60_000),
      step(SHADOWFLAME, 12),
      step(MALIGNANCE, 20),
    ]);
    expect(builtItems(viewer, story).items).toHaveLength(1);
    expect(names(viewer, story)).toEqual(["Malignance"]);
  });

  test("never lists consumables or the trinket", () => {
    const viewer = viewerHolding([MALIGNANCE, HEALTH_POTION, STEALTH_WARD]);
    expect(names(viewer, storyWith([step(MALIGNANCE, 11)]))).toEqual([
      "Malignance",
    ]);
  });

  test("without a timeline the final slots stand, in no stated order", () => {
    const viewer = viewerHolding([MALIGNANCE, 0, SHADOWFLAME]);
    const built = builtItems(viewer, storyWith(null));
    expect(built.items.map((item) => item.label)).toEqual([
      "Malignance",
      "Shadowflame",
    ]);
    expect(built.sequence).toBe(false);
    expect(builtItems(viewer, undefined).sequence).toBe(false);
  });

  test("a timeline that names none of the final items states no order", () => {
    const viewer = viewerHolding([MALIGNANCE]);
    const built = builtItems(viewer, storyWith([]));
    expect(built.items).toHaveLength(1);
    expect(built.sequence).toBe(false);
  });
});
