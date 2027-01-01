import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { mount, stopTransitions, unmount } from "#testing/next-page.tsx";
import { buildBlueMap531App } from "#src/engine/fake-bluemap.ts";
import { LiveMapEngine } from "#src/engine/livemap-bridge.ts";
import type {
  BlueMapMarkerSetObject,
  BlueMapRootMarkerSet,
} from "#src/engine/livemap-contract.ts";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import { startWithoutOlderMaps } from "#src/engine/older-maps.ts";
import { applyStormPaletteTokens } from "#src/theme/storm-theme-bridge.ts";

const SAVED = "bluemap-markerset-thestorm-old-towns-visible";

const shown = (name: string) =>
  page.getByRole("checkbox", { name: `Show ${name}` });
const button = (name: string | RegExp) => page.getByRole("button", { name });
const showing = (engine: MockLiveMapEngine) =>
  engine
    .getSnapshot()
    .markerSets.filter(({ visible }) => visible)
    .map(({ id }) => id);

beforeEach(async () => {
  localStorage.clear();
  await page.viewport(1440, 900);
});
afterEach(() => {
  unmount();
  globalThis.bluemap = undefined;
});

/** BlueMap's layer, which reads the saved choice only when it is made. */
function makeSet(id: string): BlueMapMarkerSetObject {
  const key = `bluemap-markerset-${id}-visible`;
  const set: BlueMapMarkerSetObject = {
    visible: localStorage.getItem(key) !== "false",
    data: {
      id,
      saveState: () => {
        localStorage.setItem(key, String(set.visible));
      },
    },
  };
  return set;
}

/** BlueMap's page, before or after it has read a world's layers. */
function startBlueMap(...ids: readonly string[]) {
  const sets = new Map(ids.map((id) => [id, makeSet(id)]));
  const listeners: Parameters<
    NonNullable<BlueMapRootMarkerSet["addEventListener"]>
  >[1][] = [];
  const { app } = buildBlueMap531App();
  globalThis.bluemap = {
    ...app,
    mapViewer: {
      ...app.mapViewer,
      markers: {
        markerSets: sets,
        addEventListener: (_type, listener) => {
          listeners.push(listener);
        },
      },
    },
  };
  return {
    isShown: (id: string) => sets.get(id)?.visible,
    add: (id: string) => {
      const child = makeSet(id);
      sets.set(id, child);
      for (const listener of listeners) {
        listener({ child });
      }
    },
  };
}

describe("an older map's layer nobody has switched", () => {
  test("starts off, and saves nothing for the current design", () => {
    const map = startBlueMap("thestorm-towns", "thestorm-old-towns");
    startWithoutOlderMaps();
    expect(map.isShown("thestorm-old-towns")).toBe(false);
    expect(map.isShown("thestorm-towns")).toBe(true);

    // Another world's layers, or a refresh that brings the first old plot.
    map.add("thestorm-old-plots");
    map.add("thestorm-plots");
    expect(map.isShown("thestorm-old-plots")).toBe(false);
    expect(map.isShown("thestorm-plots")).toBe(true);
    expect(localStorage).toHaveLength(0);
  });

  test("starts off when the map loads after the interface", () => {
    startWithoutOlderMaps();
    const map = startBlueMap();
    globalThis.dispatchEvent(new Event("storm:livemap-engine-ready"));
    map.add("thestorm-old-towns");
    expect(map.isShown("thestorm-old-towns")).toBe(false);
  });
});

test("keeps what a visitor chose, in either design", () => {
  const map = startBlueMap("thestorm-old-towns");
  startWithoutOlderMaps();
  const engine = new LiveMapEngine();
  engine.toggleMarkerSet("thestorm-old-towns", true);
  expect(localStorage.getItem(SAVED)).toBe("true");
  map.add("thestorm-old-towns");
  expect(map.isShown("thestorm-old-towns")).toBe(true);

  engine.toggleMarkerSet("thestorm-old-towns", false);
  map.add("thestorm-old-towns");
  expect(map.isShown("thestorm-old-towns")).toBe(false);
  engine.dispose();
});

describe("the group in Layers", () => {
  test("switches every kind at once, or one at a time", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    const before = showing(engine);
    const all = shown("From older maps");
    await expect.element(all).not.toBeChecked();
    await expect.element(shown("Old towns")).not.toBeInTheDocument();

    await userEvent.click(button("From older maps 4"));
    await userEvent.click(shown("Old Stargates"));
    expect(showing(engine)).toEqual([...before, "thestorm-old-stargates"]);
    await expect.element(all).toBePartiallyChecked();

    await userEvent.click(all);
    await expect.element(all).toBeChecked();
    await expect.element(shown("Old heritage sites")).toBeChecked();
    await userEvent.click(all);
    expect(showing(engine)).toEqual(before);

    await userEvent.click(button("Old towns 1"));
    await userEvent.click(button("Oldharbour 310, -95"));
    expect(engine.getCameraPose()).toMatchObject({ x: 310, z: -95 });
  });

  test("is absent in a world with nothing from the older maps", async () => {
    mount({ engine: new MockLiveMapEngine({ initialMapId: "frontier" }) });
    await expect.element(shown("Camps")).toBeVisible();
    await expect.element(shown("From older maps")).not.toBeInTheDocument();
  });

  test("keeps places out of the search until the map shows them", async () => {
    mount();
    const search = page.getByRole("combobox", {
      name: "Search towns, players or coordinates",
    });
    await userEvent.fill(search, "lighthouse");
    await expect.element(page.getByText(/^Nothing found/u)).toBeVisible();
    await userEvent.click(shown("From older maps"));
    await userEvent.fill(search, "lighthouse");
    await expect
      .element(page.getByRole("listbox").getByRole("option"))
      .toHaveTextContent("Old heritageOld Lighthouse402, 77");
  });
});

test("the phone layout has the group, and keeps old towns out of Towns", async () => {
  await page.viewport(390, 844);
  const engine = new MockLiveMapEngine();
  mount({ engine });
  await userEvent.click(button("Layers"));
  await userEvent.click(button("From older maps 0 of 3 kinds showing"));
  await userEvent.click(shown("Old towns"));
  await expect
    .element(button("From older maps 1 of 3 kinds showing"))
    .toBeVisible();

  const search = page.getByRole("dialog", { name: "Search the map" });
  await userEvent.click(
    search.getByRole("button", { name: "Towns", exact: true }),
  );
  await expect.element(search.getByText("Colosseum")).toBeVisible();
  await expect.element(search.getByText("Oldharbour")).not.toBeInTheDocument();

  await userEvent.click(search.getByRole("button", { name: "All" }));
  await userEvent.fill(page.getByRole("searchbox"), "older maps");
  await expect.element(shown("Old heritage sites")).toBeVisible();
  await expect.element(shown("From older maps")).not.toBeInTheDocument();
});

test.each([
  ["light", 1440],
  ["dark", 1440],
  ["light", 390],
  ["dark", 390],
] as const)("is accessible in %s at %d wide", async (mode, width) => {
  await page.viewport(width, 844);
  stopTransitions();
  mount();
  applyStormPaletteTokens("normal", mode, mode);
  if (width < 700) {
    await userEvent.click(button("Layers"));
  }
  await userEvent.click(button(/^From older maps/u));
  await userEvent.click(shown("Old Stargates"));
  await expectAccessible();
});
