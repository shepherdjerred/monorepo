import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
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
    .element(panel("How players died here").getByText("Fall").first())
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
    .element(panel("Plots").getByText("Unnamed plot").first())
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
