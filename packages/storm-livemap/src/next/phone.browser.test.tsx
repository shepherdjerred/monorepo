import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { box, mount, stopTransitions, unmount } from "#testing/next-page.tsx";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import { DEFAULT_MOCK_MAPS } from "#src/engine/mock-fixtures.ts";
import { applyStormPaletteTokens } from "#src/theme/storm-theme-bridge.ts";

const SIZES = [
  [360, 640],
  [390, 844],
  [844, 390],
] as const;

const button = (name: string) => page.getByRole("button", { name });
const inSearch = (name: string) =>
  page.getByRole("dialog", { name: "Search the map" }).getByRole("button", {
    name,
  });
const openSearch = async () => {
  await userEvent.click(button("Search the map"));
};
const type = async (text: string) => {
  await userEvent.fill(page.getByRole("searchbox"), text);
};
const openColosseum = async () => {
  await openSearch();
  await type("colos");
  await userEvent.click(inSearch("Colosseum Town, -120, 185"));
};
const searchIsClosed = () =>
  expect.element(page.getByRole("searchbox")).not.toBeInTheDocument();

beforeEach(async () => {
  localStorage.clear();
  await page.viewport(390, 844);
});
afterEach(unmount);

describe("the map's controls", () => {
  test.each(SIZES)("fit %dx%d and a fingertip", async (width, height) => {
    await page.viewport(width, height);
    mount();
    const map = box("#map-container");
    expect([map.width, map.height]).toEqual([width, height]);

    const controls = [
      ...document.querySelectorAll(
        ".stormSitePageHeader button, .lmPhone button",
      ),
    ].filter((control) => control.checkVisibility());
    expect(controls.length).toBeGreaterThan(10);
    for (const control of controls) {
      const { width: wide, height: high } = control.getBoundingClientRect();
      expect(Math.min(wide, high), control.textContent).toBeGreaterThanOrEqual(
        44,
      );
    }
    const bar = box(".stormSitePageHeader");
    const chips = box(".lmPhone > .lmChips");
    expect(bar.right <= chips.left || bar.bottom <= chips.top).toBe(true);
    expect(box(".lmBottom .lmToolGroup").right).toBeLessThanOrEqual(width);
    expect(document.documentElement.scrollWidth).toBe(width);
    // The rest of the screen is the map's.
    expect(document.elementFromPoint(width / 2, height / 2)?.id).toBe(
      "map-container",
    );
  });

  test("offers 2D and 3D, but not flying", async () => {
    mount();
    await userEvent.click(button("3D, switch to 2D"));
    await expect.element(button("2D, switch to 3D")).toBeVisible();
    await userEvent.click(button("View"));
    await expect.element(inSearch("3D")).toBeVisible();
    await expect.element(inSearch("Fly")).not.toBeInTheDocument();
  });

  test("has one view in a world that allows one", async () => {
    const maps = DEFAULT_MOCK_MAPS.map((map) => ({ ...map, flatView: false }));
    mount({ engine: new MockLiveMapEngine({ maps }) });
    await expect.element(button("Layers")).toBeVisible();
    expect(document.querySelectorAll(".lmPhone > .lmChips > *")).toHaveLength(
      4,
    );
  });
});

describe("search", () => {
  test.each([
    ["Go to spawn", "Camera reset to Spawn"],
    ["Point north", "Aligned North"],
  ])("reaches %s from the keyboard", async (name, answer) => {
    mount();
    await userEvent.keyboard("/");
    await expect.element(page.getByRole("searchbox")).toHaveFocus();
    await userEvent.keyboard(name.toLowerCase());
    await userEvent.keyboard("{Enter}");
    await searchIsClosed();
    await expect.element(page.getByText(answer)).toBeVisible();
  });

  test("offers sharing without typing", async () => {
    mount();
    await openSearch();
    await userEvent.click(inSearch("Share"));
    await expect.element(inSearch("Take a picture")).toBeVisible();
    await userEvent.click(inSearch("Copy link to this view"));
    await expect.element(page.getByText(/share link/iu)).toBeVisible();
  });

  test("finds players, worlds, layers and coordinates", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    await openSearch();
    await type("o");
    for (const name of [
      "MossyOtter Player, Hearthland",
      "Frontier World",
      "Colosseum Town, -120, 185",
    ]) {
      await expect.element(inSearch(name)).toBeVisible();
    }
    await userEvent.click(page.getByRole("checkbox", { name: "Show Towns" }));
    expect(
      engine.getSnapshot().markerSets.find(({ id }) => id === "towns")?.visible,
    ).toBe(false);

    await type("zzz");
    await expect
      .element(page.getByText("Nothing found for “zzz” in this world."))
      .toBeVisible();
    await type("12, -34");
    await userEvent.keyboard("{Enter}");
    await searchIsClosed();
    expect(engine.getCameraPose()).toMatchObject({ x: 12, z: -34 });
  });

  test("keeps to the chosen filter", async () => {
    mount();
    await userEvent.click(button("World: Hearthland"));
    await type("o");
    await expect.element(inSearch("Frontier World")).toBeVisible();
    await expect
      .element(inSearch("MossyOtter Player, Hearthland"))
      .not.toBeInTheDocument();
  });

  test("switches world and follows a player", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    await userEvent.click(button("World: Hearthland"));
    await userEvent.click(inSearch("Creative"));
    await expect.element(button("World: Creative")).toBeVisible();
    await expect.element(button("Towns")).not.toBeInTheDocument();

    await userEvent.click(button("Players, 2 online"));
    await userEvent.click(button("Follow MossyOtter"));
    await expect
      .element(page.getByText("Following MossyOtter between worlds"))
      .toBeVisible();
  });

  test("asks for a name when it can't tell who to find", async () => {
    mount();
    await userEvent.click(button("Find me"));
    await expect
      .element(page.getByLabelText("Your Minecraft name, for Find me"))
      .toHaveFocus();
  });

  test("asks for the name when Find me comes from the search", async () => {
    mount();
    await openSearch();
    await type("find me");
    await userEvent.click(inSearch("Find me"));
    await userEvent.fill(
      page.getByLabelText("Your Minecraft name, for Find me"),
      "alexbuilder",
    );
    await userEvent.click(button("Save"));
    await expect
      .element(page.getByText("Remembered AlexBuilder"))
      .toBeVisible();
  });

  test("opens the display settings from the search", async () => {
    mount();
    await openSearch();
    await type("season");
    await userEvent.click(inSearch("Display settings"));
    await expect
      .element(page.getByRole("combobox", { name: "Season" }))
      .toBeVisible();
    await expect.element(page.getByRole("searchbox")).toHaveValue("");
  });

  test("gives the focus back when it closes", async () => {
    mount();
    await openSearch();
    await userEvent.keyboard("{Escape}");
    await searchIsClosed();
    await expect.element(button("Search the map")).toHaveFocus();
  });
});

describe("place cards", () => {
  test("show a town's facts and go to the town swiped to", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    await openColosseum();
    await expect
      .element(page.getByRole("heading", { name: "Colosseum" }))
      .toHaveFocus();
    expect(engine.getCameraPose()).toMatchObject({ x: -120, z: 185 });
    const card = page.getByRole("listitem").filter({ hasText: "Colosseum" });
    await expect
      .element(card)
      .toHaveTextContent(
        "ColosseumMayorMossyOtterResidentsPixelHeron, TinCanTomCoordinates-120, 185Zoom inCopy link",
      );

    const deck = document.querySelector(".lmDeck");
    deck?.scrollTo({ left: deck.scrollWidth, behavior: "instant" });
    await vi.waitFor(() => {
      expect(engine.getCameraPose()).toMatchObject({ x: -38, z: -240 });
    });
    await userEvent.keyboard("{Escape}");
    await expect.element(card).not.toBeInTheDocument();
    await expect.element(button("Search the map")).toHaveFocus();
  });

  test("start again at a town that is opened twice", async () => {
    mount();
    await openColosseum();
    await userEvent.click(button("Previous").nth(1));
    await expect
      .element(page.getByRole("heading", { name: "Spawn" }))
      .toHaveFocus();
    await openColosseum();
    await expect
      .element(page.getByRole("heading", { name: "Colosseum" }))
      .toHaveFocus();
  });

  test("move with buttons too", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    await openColosseum();
    await userEvent.click(button("Previous").nth(1));
    await vi.waitFor(() => {
      expect(engine.getCameraPose()).toMatchObject({ x: 68, z: 66 });
    });
    await expect
      .element(page.getByRole("heading", { name: "Spawn" }))
      .toHaveFocus();
  });
});

test.each(["light", "dark"] as const)("is accessible in %s", async (mode) => {
  stopTransitions();
  mount();
  applyStormPaletteTokens("normal", mode, mode);
  await expectAccessible();
  await openSearch();
  for (const scope of ["Worlds", "Towns", "Layers", "View", "Share", "All"]) {
    await userEvent.click(inSearch(scope));
    await expectAccessible();
  }
  await type("o");
  await expectAccessible();
  await userEvent.click(inSearch("Colosseum Town, -120, 185"));
  await expectAccessible();
});
