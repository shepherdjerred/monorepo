import { describe, expect, test } from "vitest";
import { quietDesktop } from "@shepherdjerred/storm-stats/next/staff/test-setup.ts";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { SERVER_ANSWERS } from "./fixtures.ts";

const PHONE: [number, number] = [390, 844];
const DESKTOP: [number, number] = [1440, 900];

const SECTIONS = [
  ["/server", "Server and trends", "When people play"],
  ["/server#activity", "Activity", "When people play"],
  ["/server#new-players", "New players", "How far new players get"],
  ["/server#coming-back", "Coming back", "How active everyone is"],
  ["/server#community", "Community", "Playing together"],
  ["/server#health", "Health", "Connections"],
] as const;

const heading = (level: number, name: string) =>
  page.getByRole("heading", { level, name, exact: true });

const firstSlot = () => document.querySelector(".serverSlot");

quietDesktop();

describe("server and trends", () => {
  test.each(SECTIONS)("%s shows its panels", async (address, name, panel) => {
    await openSite(address, { answers: { ...SERVER_ANSWERS } });
    await expect.element(heading(1, name)).toBeVisible();
    await expect.element(heading(2, panel)).toBeVisible();
    await expectAccessible();
  });

  test.each([
    ["light", DESKTOP],
    ["light", PHONE],
    ["dark", DESKTOP],
    ["dark", PHONE],
  ] as const)("every section fits in %s at %s", async (mode, size) => {
    await page.viewport(...size);
    const router = await openSite("/server", {
      mode,
      answers: { ...SERVER_ANSWERS },
    });
    for (const [address, , panel] of SECTIONS) {
      await router.navigate({ href: address });
      await expect.element(heading(2, panel)).toBeVisible();
      await expectAccessible();
      expect(document.documentElement.scrollWidth).toBe(size[0]);
    }
  });

  test("a phone's player list keeps the sorted column", async () => {
    await page.viewport(...PHONE);
    await openSite("/server?sort=sessions", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-page/explore?sort=sessions":
          SERVER_ANSWERS["/api/v1/server-page/explore"],
      },
    });
    await expect
      .element(page.getByRole("columnheader", { name: "Sessions" }))
      .toBeVisible();
  });

  test("a picked day outside the chart is still named in the list", async () => {
    await openSite("/server?day=2026-01-05#activity", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-page/explore?day=2026-01-05":
          SERVER_ANSWERS["/api/v1/server-page/explore"],
      },
    });
    await expect
      .element(page.getByRole("combobox", { name: "Day" }))
      .toHaveValue("2026-01-05");
  });

  test("choosing a first-step group opens its players", async () => {
    await openSite("/server?milestone=town&outcome=yes#coming-back", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-page/explore?milestone=town&outcome=yes&section=retention":
          SERVER_ANSWERS["/api/v1/server-page/explore"],
        "/api/v1/server-page/explore?section=retention&milestone=town&outcome=yes":
          SERVER_ANSWERS["/api/v1/server-page/explore"],
      },
    });
    await expect.element(heading(2, "New players")).toBeVisible();
    await page.getByRole("button", { name: "Close the list" }).click();
    await expect.element(heading(2, "New players")).not.toBeInTheDocument();
  });

  test("the keyboard pins a moment of the server's health", async () => {
    const router = await openSite("/server#health", {
      answers: { ...SERVER_ANSWERS },
    });
    const slowest = page.getByRole("button", { name: "Slowest moment" });
    await expect.element(slowest).toBeVisible();
    await slowest.click();
    await expect.poll(() => router.state.location.searchStr).toContain("at=");
    // A moment in the chart answers the keyboard too: Enter pins it, and a
    // second Enter releases it.
    const slot = firstSlot();
    if (!(slot instanceof SVGElement)) throw new TypeError("no chart moment");
    slot.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => slot.getAttribute("aria-pressed")).toBe("true");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => slot.getAttribute("aria-pressed")).toBe("false");
    expect(router.state.location.hash).toBe("health");
  });

  test("each moment of the server's health is a button that pins it", async () => {
    await openSite("/server#health", { answers: { ...SERVER_ANSWERS } });
    await expect.element(heading(2, "Connections")).toBeVisible();
    await expect.poll(() => firstSlot()?.getAttribute("role")).toBe("button");
    expect(firstSlot()?.getAttribute("aria-pressed")).toBe("false");
    firstSlot()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await expect
      .poll(() => firstSlot()?.getAttribute("aria-pressed"))
      .toBe("true");
    // Choosing it again lets it go.
    firstSlot()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await expect
      .poll(() => firstSlot()?.getAttribute("aria-pressed"))
      .toBe("false");
    await expectAccessible();
  });

  test("hours by world and mode hide when none are sent", async () => {
    const explore = SERVER_ANSWERS["/api/v1/server-page/explore"];
    await openSite("/server", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-page/explore": {
          ...explore,
          body: { ...explore.body, playtime: { worlds: [], modes: [] } },
        },
      },
    });
    await expect
      .element(page.getByRole("button", { name: "See the players" }))
      .toBeVisible();
    for (const name of ["Hours played by world", "Hours played by game mode"])
      await expect.element(heading(2, name)).not.toBeInTheDocument();
  });

  test("health without who is where leaves those figures out", async () => {
    const health = SERVER_ANSWERS["/api/v1/server-health?window=24h"];
    if (health.body.latest === null) throw new Error("fixture has no reading");
    const {
      activeRwfMatches: _rwf,
      activeArenaRuns: _arena,
      ...latest
    } = health.body.latest;
    await openSite("/server#health", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-health?window=24h": {
          ...health,
          body: {
            ...health.body,
            latest: { ...latest, worlds: [] },
          },
        },
      },
    });
    await expect.element(heading(2, "Connections")).toBeVisible();
    await expect.element(heading(2, "Worlds")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Colosseum run");
    expect(document.body.textContent).not.toContain("Search and Destroy match");
    await expectAccessible();
  });

  test("the list says how many of the people have a name", async () => {
    const explore = SERVER_ANSWERS["/api/v1/server-page/explore"];
    await openSite("/server", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-page/explore": {
          ...explore,
          body: {
            ...explore.body,
            players: {
              ...explore.body.players,
              total: explore.body.players.total - 3,
            },
          },
        },
      },
    });
    await page.getByRole("button", { name: "See the players" }).click();
    await expect.element(page.getByText("61 named players")).toBeVisible();
  });

  test("changing section keeps the filters it accepts", async () => {
    const explore = SERVER_ANSWERS["/api/v1/server-page/explore"];
    await openSite("/server?platform=java&day=2026-12-20", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-page/explore?platform=java&day=2026-12-20": explore,
      },
    });
    const nav = page.getByRole("navigation", {
      name: "Server and trends sections",
    });
    const link = (name: string) => nav.getByRole("link", { name, exact: true });
    await expect
      .element(link("Activity"))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(link("Coming back"))
      .toHaveAttribute("href", "/server?platform=java#coming-back");
    await expect
      .element(link("Community"))
      .toHaveAttribute("href", "/server#community");
    await expect
      .element(link("Health"))
      .toHaveAttribute("href", "/server?platform=java&day=2026-12-20#health");
  });

  test("a public visitor sees no staff links or addresses", async () => {
    await openSite("/server#community", { answers: { ...SERVER_ANSWERS } });
    await expect.element(heading(2, "Joins")).toBeVisible();
    expect(document.querySelector('a[href^="/staff/"]')).toBeNull();
    expect(document.body.textContent).not.toContain("join.ts-mc.net");
  });
});

/** How far down its own chart each health plot starts, whatever is scrolled. */
const plotTops = () =>
  [...document.querySelectorAll(".serverCharts .statsChartPlot")].map(
    (plot) =>
      plot.getBoundingClientRect().top -
      (plot.closest("figure")?.getBoundingClientRect().top ?? 0),
  );

describe("the server's health", () => {
  test("a pinned moment that can't load can still be released", async () => {
    const router = await openSite("/server?at=not-a-time#health", {
      answers: { ...SERVER_ANSWERS },
    });
    await page.getByRole("button", { name: "Back to the latest" }).click();
    await expect
      .poll(() => router.state.location.searchStr)
      .not.toContain("at=");
    await expect
      .element(page.getByRole("button", { name: "Slowest moment" }))
      .toHaveFocus();
    await expect.element(heading(2, "Worlds")).toBeVisible();
  });

  test("each health chart's readings are also a table", async () => {
    await openSite("/server#health", { answers: { ...SERVER_ANSWERS } });
    await expect.element(heading(2, "Over time")).toBeVisible();
    await page.getByText("View as a table").first().click();
    await expect
      .element(page.getByRole("table", { name: /Ticks a second/u }))
      .toBeVisible();
    await expectAccessible();
  });

  test("opening one chart's table leaves its neighbour's plot where it was", async () => {
    await page.viewport(...DESKTOP);
    await openSite("/server#health", { answers: { ...SERVER_ANSWERS } });
    await expect.element(heading(2, "Over time")).toBeVisible();
    await expect.poll(() => plotTops().length).toBeGreaterThan(1);
    const [, neighbour] = plotTops();
    await page.getByText("View as a table").first().click();
    await expect
      .element(page.getByRole("table", { name: /Ticks a second/u }))
      .toBeVisible();
    expect(plotTops()[1]).toBe(neighbour);
  });

  test("a world nobody plays in still reads as a name", async () => {
    const health = SERVER_ANSWERS["/api/v1/server-health?window=24h"];
    const { latest } = health.body;
    const [first] = latest?.worlds ?? [];
    if (latest === null || first === undefined)
      throw new Error("fixture has no reading");
    await openSite("/server#health", {
      answers: {
        ...SERVER_ANSWERS,
        "/api/v1/server-health?window=24h": {
          ...health,
          body: {
            ...health.body,
            latest: { ...latest, worlds: [{ ...first, world: "rwf_lobby" }] },
          },
        },
      },
    });
    await expect
      .element(page.getByText("Search and Destroy lobby"))
      .toBeVisible();
  });
});
