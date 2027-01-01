import { focusManager } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { themeCatalog } from "@shepherdjerred/storm-theme";
import { mountAppHeader } from "@shepherdjerred/storm-theme/chrome";
import "@shepherdjerred/storm-theme/styles.css";
import "@shepherdjerred/storm-theme/site.css";
import "@shepherdjerred/storm-theme/react.css";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import {
  DEFAULT_MOCK_MAPS,
  DEFAULT_MOCK_PLAYERS,
  readMockPlayersIn,
} from "#src/engine/mock-fixtures.ts";
import { readPlayersIn } from "#src/engine/use-world-players.ts";
import { LayersPanel, PLAYER_SET_ID } from "#src/next/layers-panel.tsx";
import { NextApp } from "#src/next/app.tsx";
import { applyStormPaletteTokens } from "#src/theme/storm-theme-bridge.ts";
import "#src/styles/map-container.css";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/next/styles/frame.css";
import "#src/next/styles/panels.css";
import "#src/next/styles/search.css";

let root: Root | undefined;

/** The page's own markup: the map, then the theme root with the interface. */
function mount({
  engine = new MockLiveMapEngine(),
  readPlayers = readMockPlayersIn,
  webGlSupported = true,
} = {}): void {
  document.documentElement.dataset["stormSurface"] = "livemap";
  const map = document.createElement("div");
  map.id = "map-container";
  const themeRoot = document.createElement("div");
  themeRoot.id = "storm-theme-root";
  const account = document.createElement("div");
  account.dataset["stormAccount"] = "";
  const host = document.createElement("div");
  host.id = "app";
  themeRoot.append(account, host);
  document.body.append(map, themeRoot);
  const searchSlot = mountAppHeader(themeRoot, new Date());
  root = createRoot(host);
  flushSync(() => {
    root?.render(
      <NextApp
        engine={engine}
        searchSlot={searchSlot}
        webGlSupported={webGlSupported}
        readPlayers={readPlayers}
      />,
    );
  });
}

function box(selector: string): DOMRect {
  const element = document.querySelector(selector);
  if (element === null) {
    throw new Error(`Nothing matches ${selector}`);
  }
  return element.getBoundingClientRect();
}

const searchBox = () =>
  page.getByRole("combobox", { name: "Search towns, players or coordinates" });
const results = () => page.getByRole("listbox");

const frontier = () => page.getByRole("button", { name: /^Frontier/u });

/** The text of one world in the list shown on narrow screens. */
const option = (name: string) =>
  [...document.querySelectorAll("option")].find((item) =>
    item.textContent.startsWith(name),
  )?.textContent;

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  localStorage.clear();
  await page.viewport(1440, 900);
});

afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("the next design's frame", () => {
  test.each([
    [1440, 900],
    [1024, 768],
    [700, 800],
    [390, 844],
  ])(
    "gives the map all the room below the bars at %dx%d",
    async (width, height) => {
      await page.viewport(width, height);
      mount();

      const map = box("#map-container");
      expect(box(".stormSitePageHeader").bottom).toBe(box(".lmBar").top);
      expect(map.top).toBe(box(".lmBar").bottom);
      expect(map.bottom).toBe(height);
      expect(map.width).toBe(width);
      // Nothing may push the page wider or hang off its edge.
      for (const selector of [".lmSearch", ".lmCopyIp", ".lmPanels"]) {
        expect(box(selector).right).toBeLessThanOrEqual(width);
        expect(box(selector).left).toBeGreaterThanOrEqual(0);
      }
      const logo = box(".stormSiteSmallLogo");
      expect(logo.right).toBeLessThanOrEqual(box(".lmSearch").left);
    },
  );

  test("lets presses between the panels reach the map", async () => {
    mount();
    const map = box("#map-container");
    for (const [x, y] of [
      [200, 200],
      [720, 20],
    ] as const) {
      expect(document.elementFromPoint(map.left + x, map.top + y)?.id).toBe(
        "map-container",
      );
    }
  });

  test("names every tool without a browser tooltip", async () => {
    mount();
    await expect
      .element(page.getByRole("button", { name: "Take a picture" }))
      .toBeVisible();
    expect(document.querySelectorAll("[title]")).toHaveLength(0);
    await userEvent.hover(page.getByRole("button", { name: "Point north" }));
    await vi.waitFor(() => {
      expect(document.querySelector(".stormTooltip")?.textContent).toBe(
        "Point north",
      );
    });
  });

  test("changes the view", async () => {
    mount();
    const flat = page.getByRole("button", { name: "2D" });
    await userEvent.click(flat);
    await expect.element(flat).toHaveAttribute("aria-pressed", "true");
  });

  test("asks for a name when it can't tell who to find", async () => {
    mount();
    await userEvent.click(page.getByText("Players · 2"));
    await userEvent.click(page.getByRole("button", { name: "Find me" }));
    const name = page.getByLabelText("Your Minecraft name, for Find me");
    await expect.element(name).toHaveFocus();
    await userEvent.fill(name, "alexbuilder");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect
      .element(page.getByText("Remembered AlexBuilder"))
      .toBeVisible();
  });

  test.each(["light", "dark"] as const)(
    "is accessible in %s, in every season and without WebGL",
    async (mode) => {
      // A colour halfway through its transition is not one to measure.
      const still = document.createElement("style");
      still.textContent = "* { transition: none !important; }";
      document.body.append(still);
      mount();
      await userEvent.click(page.getByText("Display"));
      await userEvent.click(page.getByRole("button", { name: "Towns 3" }));
      for (const { id } of themeCatalog.themes) {
        applyStormPaletteTokens(id, mode, mode);
        await expectAccessible();
      }
      await userEvent.fill(searchBox(), "spawn");
      await expect.element(results().getByRole("option")).toBeVisible();
      await expectAccessible();

      root?.unmount();
      document.body.replaceChildren();
      mount({ webGlSupported: false });
      await expect
        .element(page.getByText("LiveMap can't run in this browser"))
        .toBeVisible();
      await expectAccessible();
    },
  );
});

describe("search", () => {
  test("opens with a slash and follows the chosen player", async () => {
    mount();
    const search = searchBox();
    await userEvent.keyboard("/");
    await expect.element(search).toHaveFocus();
    await userEvent.fill(search, "builder");
    await expect
      .element(results().getByRole("option"))
      .toHaveTextContent("PlayerAlexBuilderFrontier");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByText("Following AlexBuilder between worlds"))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Stop" }));
    await expect
      .element(page.getByText("Following AlexBuilder between worlds"))
      .not.toBeInTheDocument();
  });

  test("moves through the results and goes to the clicked one", async () => {
    mount();
    await userEvent.fill(searchBox(), "co");
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(results().getByRole("option", { selected: true }))
      .toBeVisible();
    await userEvent.fill(searchBox(), "120, -340");
    await userEvent.click(results().getByRole("option"));
    await expect.element(page.getByText("X 120  Y 69  Z -340")).toBeVisible();
  });

  test("says when nothing matches", async () => {
    mount();
    await userEvent.fill(searchBox(), "zzz");
    await expect
      .element(page.getByText("Nothing found for “zzz” in this world."))
      .toBeVisible();
  });
});

describe("players in other worlds", () => {
  test("counts them and says where they are", async () => {
    mount();
    await expect.element(frontier()).toHaveTextContent("Frontier1 online");
    await expect
      .element(page.getByRole("listitem").filter({ hasText: "AlexBuilder" }))
      .toHaveTextContent("AAlexBuilderFrontierFollowStats");
  });

  test("shows no count, rather than 0, when a world can't be read", async () => {
    await page.viewport(1024, 768);
    mount({
      readPlayers: async (mapId: string) => {
        await Promise.resolve();
        if (mapId === "frontier") {
          throw new Error("offline");
        }
        return [];
      },
    });
    await vi.waitFor(() => {
      expect(option("Farreach")).toBe("Farreach 0 online");
    });
    expect(option("Frontier")).toBe("Frontier");
    await expect.element(page.getByText("Another world")).toBeVisible();
  });

  test("asks every 10 seconds, but not while the page is hidden", async () => {
    vi.useFakeTimers();
    const readPlayers = vi.fn(async () => {
      await Promise.resolve();
      return [];
    });
    mount({ readPlayers });
    await pass(0);
    const worlds = readPlayers.mock.calls.length;
    expect(worlds).toBeGreaterThan(1);
    await pass(10_000);
    expect(readPlayers).toHaveBeenCalledTimes(worlds * 2);
    focusManager.setFocused(false);
    await pass(60_000);
    expect(readPlayers).toHaveBeenCalledTimes(worlds * 2);
    focusManager.setFocused(undefined);
  });

  test("leaves out players the file marks as elsewhere", async () => {
    const fetchFile = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        players: [
          { uuid: "here", name: "Here", foreign: false },
          { uuid: "elsewhere", name: "Elsewhere", foreign: true },
        ],
      }),
    );
    const { signal } = new AbortController();
    expect(await readPlayersIn("world_nether", signal)).toEqual(["here"]);
    expect(fetchFile.mock.calls[0]?.[0]).toBe(
      "./maps/world_nether/live/players.json",
    );
    fetchFile.mockResolvedValue(new Response("", { status: 503 }));
    await expect(readPlayersIn("world_nether", signal)).rejects.toThrow("503");
    fetchFile.mockRestore();
  });
});

describe("layers", () => {
  test("hides a layer and goes to a place in it", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    const shown = page.getByRole("checkbox", { name: "Show Towns" });
    await expect.element(shown).toBeChecked();
    await userEvent.click(shown);
    await expect.element(shown).not.toBeChecked();
    expect(
      engine.getSnapshot().markerSets.find(({ id }) => id === "towns")?.visible,
    ).toBe(false);

    await userEvent.click(page.getByRole("button", { name: "Towns 3" }));
    await userEvent.click(
      page.getByRole("button", { name: "Colosseum -120, 185" }),
    );
    expect(engine.getCameraPose()).toMatchObject({ x: -120, z: 185 });
  });

  test("filters a long list", async () => {
    mount();
    const place = {
      setId: "towns",
      position: { x: 1, y: 2, z: 3 },
      listed: true,
    };
    const markers = ["Ash", "Birch", "Cedar", "Dell", "Elm", "Fern"].map(
      (label) => ({ ...place, id: label, label }),
    );
    const layer = {
      id: "towns",
      label: "Woods",
      visible: true,
      toggleable: true,
    };
    flushSync(() => {
      root?.render(
        <LayersPanel
          layers={[
            { ...layer, count: markers.length, markers },
            { ...layer, id: PLAYER_SET_ID, label: "Player", count: 4, markers },
          ]}
          startsOpen
          onToggleLayer={vi.fn()}
          onGoTo={vi.fn()}
        />,
      );
    });
    const heads = page.getByRole("listitem").filter({ hasText: "Player" });
    await expect.element(heads).toHaveTextContent("Player heads");
    await expect.element(heads.getByRole("button")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Woods 6" }));
    const filter = page.getByLabelText("Filter Woods");
    await userEvent.fill(filter, "ce");
    await expect
      .element(page.getByRole("button", { name: "Cedar 1, 3" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Ash 1, 3" }))
      .not.toBeInTheDocument();
    await userEvent.fill(filter, "zz");
    await expect.element(page.getByText("Nothing found.")).toBeVisible();
  });

  test("offers no list for a layer without places", async () => {
    mount();
    await expect
      .element(page.getByRole("checkbox", { name: "Show World border" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "World border 1" }))
      .not.toBeInTheDocument();
  });
});

const openDisplay = async () => {
  await userEvent.click(page.getByText("Display"));
};

describe("display", () => {
  test("changes the map's settings and resets them", async () => {
    const engine = new MockLiveMapEngine();
    mount({ engine });
    await openDisplay();
    await userEvent.click(page.getByRole("button", { name: "Dusk" }));
    await userEvent.click(page.getByRole("button", { name: "Crisp" }));
    await userEvent.click(page.getByLabelText("Chunk borders"));
    await userEvent.fill(
      page.getByRole("slider", { name: "Sharp terrain" }),
      "300",
    );
    expect(engine.getSnapshot().renderSettings).toMatchObject({
      sunlight: 0.6,
      superSampling: 2,
      chunkBorders: true,
      hiresDistance: 300,
    });
    await userEvent.click(
      page.getByRole("button", { name: "Reset map settings" }),
    );
    expect(engine.getSnapshot().renderSettings.superSampling).toBe(1);
  });

  test("changes the season", async () => {
    mount();
    await openDisplay();
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Season" }),
      "spring",
    );
    await vi.waitFor(() => {
      expect(document.documentElement.dataset["stormTheme"]).toBe("spring");
    });
  });

  test("leaves out flying where the world doesn't allow it", async () => {
    const maps = DEFAULT_MOCK_MAPS.map((map) => ({
      ...map,
      freeFlightView: false,
    }));
    mount({ engine: new MockLiveMapEngine({ maps }) });
    await openDisplay();
    await expect
      .element(page.getByLabelText("Copy pictures to clipboard"))
      .toBeVisible();
    for (const name of ["Fly mouse speed", "Invert mouse when flying"]) {
      await expect.element(page.getByLabelText(name)).not.toBeInTheDocument();
    }
    await expect
      .element(page.getByRole("button", { name: "Fly" }))
      .not.toBeInTheDocument();
  });
});

test("shows the initial of a player whose head can't load", async () => {
  const [player] = DEFAULT_MOCK_PLAYERS;
  if (player === undefined) {
    throw new Error("Missing mock player");
  }
  mount({
    engine: new MockLiveMapEngine({
      players: [{ ...player, headUrl: "/missing-head.png" }],
    }),
  });
  await expect.element(page.getByText("M", { exact: true })).toBeVisible();
  expect(document.querySelector(".lmHead img")).toBeNull();
});
