import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  MAP_PICTURES_API_PATH,
  type MapPicture,
} from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { TOWNS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { pictureOf } from "@shepherdjerred/storm-stats/next/maps/fixtures.ts";
import { towns } from "@shepherdjerred/storm-stats/next/towns/fixtures.ts";
import { COVERAGE, CREATIVE, FRONTIER, SKYLANDS, WORLDS } from "./fixtures.ts";

const answers = {
  ...COVERAGE,
  "/api/v1/worlds": { body: WORLDS },
  "/api/v1/worlds/frontier": { body: FRONTIER },
  "/api/v1/worlds/creative": { body: CREATIVE },
  "/api/v1/worlds/skylands": { body: SKYLANDS },
};

const panel = (name: string) => page.getByRole("region", { name, exact: true });
const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

test("the Worlds page leaves a world with too few players out of every figure", async () => {
  await openSite("/worlds", { answers });
  await expect.element(panel("Where people play")).toBeVisible();
  // 620 of the 1,336 hours in the five worlds whose hours are shown.
  await expect
    .element(panel("Where people play").getByText("620h · 46%").first())
    .toBeVisible();
  expect(panel("Where people play").element().textContent).not.toContain(
    "Creative",
  );
  await expect
    .element(page.getByRole("row", { name: /Creative/u }))
    .not.toBeInTheDocument();
  await expect.element(panel("Travel").getByText("574").first()).toBeVisible();
  await expect
    .element(
      panel("Busiest routes")
        .getByText("Hearthland (Spawn) to Frontier")
        .first(),
    )
    .toBeVisible();
  await expect
    .element(panel("How they got there").getByText("/spawn").first())
    .toBeVisible();
  await expectAccessible();
});

test("the Travel section shows only travel", async () => {
  await openSite("/worlds#travel", { answers });
  await expect.element(panel("Busiest routes")).toBeVisible();
  expect(panel("Where people play").query()).toBeNull();
});

test("a world page shows its places and only the counts it has", async () => {
  await openSite("/worlds/frontier", { answers });
  await expect.element(heading("Frontier")).toBeVisible();
  await expect
    .element(panel("Towns here").getByText("Sample Hollow").first())
    .toBeVisible();
  await expect
    .element(panel("How players died here").getByText("Falling").first())
    .toBeVisible();
  await expect
    .element(
      panel("Where random teleports landed").getByText("Snowy plains").first(),
    )
    .toBeVisible();
  expect(panel("Dragon fights").query()).toBeNull();
  expect(panel("Quest givers visited").query()).toBeNull();
  await expectAccessible();
});

test("a world with too few players still shows what it is", async () => {
  await openSite("/worlds/creative", { answers });
  await expect
    .element(panel("Plots").getByText("SampleBuilder · 2 plots"))
    .toBeVisible();
  await expect.element(panel("Get a plot")).toBeVisible();
  await expect
    .element(page.getByText(/Fewer than 5 players were here/u))
    .toBeVisible();
  expect(panel("Arrivals").query()).toBeNull();
  await expectAccessible();
});

test("Skylands shows its towers", async () => {
  await openSite("/worlds/skylands", { answers });
  await expect
    .element(page.getByRole("img", { name: /19 launch towers/u }))
    .toBeVisible();
  await expect
    .element(panel("Busiest launch towers").getByText("Tower H").first())
    .toBeVisible();
  await page.getByText("Tower positions").click();
  const positions = page.getByRole("table", { name: /Launch towers/u });
  await expect
    .element(positions.getByRole("row", { name: "I1 890 east 586 south" }))
    .toBeVisible();
  await expectAccessible();
});

test("the headings show when no read answers", async () => {
  await openSite("/worlds/frontier");
  await expect.element(heading("Frontier")).toBeVisible();
  await expect.element(page.getByRole("alert")).toBeVisible();
});

test("the front page's heading and worlds show when no read answers", async () => {
  await openSite("/worlds");
  await expect.element(heading("Worlds")).toBeVisible();
  await expect
    .element(
      page.getByRole("main").getByRole("link", { name: "Frontier" }).first(),
    )
    .toBeVisible();
});

const pictures: readonly MapPicture[] = [
  pictureOf("world-frontier", "frontier"),
  pictureOf("world-skylands", "skylands"),
];
const withPictures = {
  ...answers,
  [MAP_PICTURES_API_PATH]: { body: { pictures } },
  [TOWNS_API_PATH]: { body: towns },
};

test.each([
  ["light", 1440],
  ["dark", 390],
] as const)(
  "a world with a picture shows its towns on it, in %s at %s",
  async (mode, width) => {
    await page.viewport(width, 900);
    await openSite("/worlds/frontier", { mode, answers: withPictures });
    const above = panel("Frontier from above");
    await expect
      .element(above.getByRole("img", { name: "Frontier from above" }))
      .toHaveAttribute("loading", "lazy");
    await expect
      .element(above.getByRole("link", { name: "Exampleton" }))
      .toHaveAttribute("href", "/towns/Exampleton");
    await expectAccessible();
    expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
  },
);

test("Skylands draws its towers on the picture", async () => {
  await openSite("/worlds/skylands", { answers: withPictures });
  await expect
    .element(page.getByRole("img", { name: /^Skylands from above with/u }))
    .toBeVisible();
  await expectAccessible();
});

test("a world without a picture has no panel for one", async () => {
  await openSite("/worlds/frontier", { answers });
  await expect.element(heading("Frontier")).toBeVisible();
  await expect.element(panel("Frontier from above")).not.toBeInTheDocument();
});

test("a world map says when its towns can't be loaded", async () => {
  await openSite("/worlds/frontier", {
    answers: {
      ...withPictures,
      [TOWNS_API_PATH]: { status: 500, body: { error: "Sample failure" } },
    },
  });
  await expect
    .element(panel("Frontier from above").getByRole("alert"))
    .toBeVisible();
});

test("no cause of death is written as the game writes it", async () => {
  const causes = [
    { kind: "environment", id: "ENTITY_ATTACK", deaths: 6 },
    { kind: "environment", id: "ENTITY_EXPLOSION", deaths: 2 },
    { kind: "environment", id: "FIRE_TICK", deaths: 3 },
    { kind: "environment", id: "LAVA", deaths: 1 },
    { kind: "environment", id: "SOMETHING_NEW", deaths: 1 },
    { kind: "mob", id: "NPC", deaths: 1 },
  ] as const;
  await openSite("/worlds/frontier", {
    answers: {
      ...answers,
      "/api/v1/worlds/frontier": {
        body: { ...FRONTIER, week: { ...FRONTIER.week, causes } },
      },
    },
  });
  const died = panel("How players died here");
  await expect.element(died.getByText("A creature").first()).toBeVisible();
  const text = died.element().textContent;
  for (const raw of [/entity/iu, /tick/iu, /lava(?! and)/iu, /new/iu, /npc/iu])
    expect(text).not.toMatch(raw);
  expect(text).toContain("Lava and fire4");
  expect(text).toContain("Something else1");
});
