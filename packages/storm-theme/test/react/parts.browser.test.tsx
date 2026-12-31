import { useLayoutEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "#src/styles.css";
import "#src/site.css";
import "#src/react/react.css";
import { themeCatalog } from "#src/catalog.ts";
import {
  BarList,
  Carousel,
  DataTable,
  Panel,
  PinnedMap,
  Select,
  StatTiles,
  StormLinkProvider,
  Tooltip,
} from "#src/react/index.ts";
import { applySurface } from "#src/surface.ts";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import {
  Gallery,
  GameTabs,
  Highlights,
  HoursChart,
  TownMap,
  TownTable,
  WorldSelect,
} from "./gallery.tsx";

const PHONE = { width: 375, height: 800 };
const DESKTOP = { width: 1280, height: 900 };
const MODES = ["light", "dark"] as const;
const [classic] = themeCatalog.themes;
if (classic === undefined) throw new Error("The theme catalog is empty");

function useTheme(
  theme: (typeof themeCatalog.themes)[number],
  mode: (typeof MODES)[number],
): void {
  applySurface(theme, mode, "stats", new URL("https://ts-mc.example/"));
  document.body.style.background = "var(--storm-content-bg)";
}

/** A real tap, so the browser sends its whole event sequence. */
async function tap(element: Element): Promise<void> {
  const frame = globalThis.frameElement?.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const point = {
    x: (frame?.left ?? 0) + box.left + box.width / 2,
    y: (frame?.top ?? 0) + box.top + box.height / 2,
  };
  await cdp().send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [point],
  });
  await cdp().send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

function barWidths(): string[] {
  return [...document.querySelectorAll<HTMLElement>(".stormBar")].map(
    (bar) => bar.style.width,
  );
}

function marker(name: string) {
  return page.getByRole("button", { name });
}

function visibleTooltip(): string | undefined {
  return document.querySelector(".stormTooltip")?.textContent;
}

let consoleError = vi.spyOn(console, "error");

beforeEach(async () => {
  consoleError = vi.spyOn(console, "error");
  await page.viewport(DESKTOP.width, DESKTOP.height);
  useTheme(classic, "light");
});

afterEach(() => {
  // React reports invalid markup and missing keys here.
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});

const PARTS: readonly (readonly [string, ReactNode])[] = [
  [
    "Panel",
    <Panel key="panel" title="Towns" note="8 of them">
      Text
    </Panel>,
  ],
  [
    "StatTiles",
    <StatTiles
      key="tiles"
      items={[{ key: "a", value: "7", label: "members", href: "#a" }]}
    />,
  ],
  [
    "BarList",
    <BarList key="bars" rows={[{ key: "a", label: "Oakmere", value: 3 }]} />,
  ],
  ["DataTable", <TownTable key="table" />],
  ["Tabs", <GameTabs key="tabs" />],
  ["Select", <WorldSelect key="select" />],
  [
    "Tooltip",
    <Tooltip key="tooltip" content="More about it">
      Sample data
    </Tooltip>,
  ],
  ["TooltipGroup", <HoursChart key="chart" />],
  ["PinnedMap", <TownMap key="map" />],
  ["Carousel", <Highlights key="carousel" />],
];

test.each(PARTS)("%s has no axe violations", async (_name, part) => {
  await render(<main>{part}</main>);
  await expectAccessible();
});

test("every theme and mode passes axe and fits a phone and a desktop", async () => {
  await render(<Gallery />);
  for (const size of [DESKTOP, PHONE]) {
    await page.viewport(size.width, size.height);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      size.width,
    );
    for (const theme of themeCatalog.themes)
      for (const mode of MODES) {
        useTheme(theme, mode);
        await expectAccessible();
      }
  }
}, 120_000);

test("Panel names its section and is anonymous without a title", async () => {
  await render(
    <>
      <Panel title="Towns" id="towns">
        A
      </Panel>
      <Panel>B</Panel>
    </>,
  );
  await expect
    .element(page.getByRole("region", { name: "Towns" }))
    .toHaveAttribute("id", "towns");
  expect(page.getByRole("region").elements()).toHaveLength(1);
});

test("links go through the site's router link", async () => {
  await render(
    <StormLinkProvider
      link={({ children, ...props }) => (
        <a data-router {...props}>
          {children}
        </a>
      )}
    >
      <StatTiles
        items={[{ key: "a", value: "7", label: "members", href: "/members" }]}
      />
    </StormLinkProvider>,
  );
  await expect
    .element(page.getByRole("link", { name: "7 members" }))
    .toHaveAttribute("data-router");
});

test("BarList scales to the largest row and survives all zeroes", async () => {
  const view = await render(
    <BarList
      rows={[
        { key: "a", label: "A", value: 1200 },
        { key: "b", label: "B", value: 300, display: "300 h" },
      ]}
    />,
  );
  expect(barWidths()).toEqual(["100%", "25%"]);
  await expect.element(page.getByText("1,200")).toBeVisible();
  await view.rerender(<BarList rows={[{ key: "a", label: "A", value: 0 }]} />);
  expect(barWidths()).toEqual(["0%"]);
});

test("DataTable sorts from its headers and announces it", async () => {
  await render(<TownTable />);
  const members = page.getByRole("columnheader", { name: "Members" });
  await expect.element(members).not.toHaveAttribute("aria-sort");
  await userEvent.click(page.getByRole("button", { name: "Members" }));
  await expect.element(members).toHaveAttribute("aria-sort", "descending");
  await userEvent.keyboard("{Enter}");
  await expect.element(members).toHaveAttribute("aria-sort", "ascending");
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("Sorted by Members, ascending");
  await expect
    .element(page.getByRole("rowheader").first())
    .toHaveTextContent("Saltmarsh");
});

/** One table wider than its box and one that fits. */
function WideAndNarrow() {
  return (
    <div style={{ width: 200 }}>
      <DataTable
        caption="Wide"
        rows={[]}
        rowKey={() => "none"}
        empty="No towns match."
        columns={["Alphabetical", "Numerical", "Chronological"].map(
          (header) => ({ key: header, header, cell: () => null }),
        )}
      />
      <DataTable
        caption="Narrow"
        rows={[]}
        rowKey={() => "none"}
        columns={[{ key: "a", header: "A", cell: () => null }]}
      />
    </div>
  );
}

/** A resize observer that has not reported yet. */
class SilentObserver {
  readonly observed: Element[] = [];
  observe(element: Element): void {
    this.observed.push(element);
  }
  disconnect(): void {
    this.observed.length = 0;
  }
}

/** The table region's tab stop as it is now, without waiting for one. */
function tabStop(name: string): string | null {
  return page.getByRole("region", { name }).element().getAttribute("tabindex");
}

test("DataTable has its tab stop before its resize observer reports", async () => {
  vi.stubGlobal("ResizeObserver", SilentObserver);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  await render(<WideAndNarrow />);
  expect(tabStop("Wide")).toBe("0");
  expect(tabStop("Narrow")).toBeNull();
});

test("DataTable is a tab stop only while it scrolls, and has an empty state", async () => {
  await render(<WideAndNarrow />);
  await expect
    .element(page.getByRole("region", { name: "Wide" }))
    .toHaveAttribute("tabindex", "0");
  await expect
    .element(page.getByRole("region", { name: "Narrow" }))
    .not.toHaveAttribute("tabindex");
  await expect.element(page.getByText("No towns match.")).toBeVisible();
});

test("Tabs move with the arrow keys and label their panel", async () => {
  await render(<GameTabs />);
  await userEvent.click(page.getByRole("tab", { name: "Matches" }));
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(page.getByRole("tab", { name: "Maps" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(page.getByRole("tabpanel", { name: "Maps" }))
    .toHaveTextContent("Showing maps.");
});

test("Select is a labelled native select that shows the chosen option", async () => {
  await render(<WorldSelect />);
  const select = page.getByRole("combobox", { name: "World" });
  expect(document.querySelector("select > button")?.textContent).toBe(
    "Every world",
  );
  await userEvent.selectOptions(select, "nether");
  await expect.element(select).toHaveValue("nether");
  expect(document.querySelector("select > button")?.textContent).toBe(
    "The Nether",
  );
});

test("Select rejects a value it has no option for", async () => {
  await expect(
    render(
      <Select
        label="World"
        value="missing"
        options={[]}
        onChange={() => {
          throw new Error("unreachable");
        }}
      />,
    ),
  ).rejects.toThrow('Select "World" has no option "missing"');
  consoleError.mockClear();
});

test("Tooltip opens on hover, focus and tap, and closes with Escape", async () => {
  await render(
    <>
      <button type="button">Before</button>
      <Tooltip content="More about it">Sample data</Tooltip>
    </>,
  );
  const trigger = page.getByRole("button", { name: "Sample data" });
  await expect.element(trigger).toHaveAccessibleDescription("More about it");
  expect(document.querySelector("[title]")).toBeNull();

  await userEvent.hover(trigger);
  await expect.poll(visibleTooltip).toBe("More about it");
  // The bubble itself can be hovered for as long as it takes to read.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await userEvent.hover(page.getByRole("tooltip"));
  vi.advanceTimersByTime(1000);
  vi.useRealTimers();
  expect(visibleTooltip()).toBe("More about it");
  await userEvent.keyboard("{Escape}");
  await expect.poll(visibleTooltip).toBeUndefined();
  await userEvent.hover(page.getByRole("button", { name: "Before" }));

  await userEvent.click(page.getByRole("button", { name: "Before" }));
  await userEvent.keyboard("{Tab}");
  await expect.poll(visibleTooltip).toBe("More about it");
  await userEvent.keyboard("{Escape}");
  await expect.poll(visibleTooltip).toBeUndefined();
  await expect.element(trigger).toHaveFocus();

  await tap(trigger.element());
  await expect.poll(visibleTooltip).toBe("More about it");
  await tap(page.getByRole("button", { name: "Before" }).element());
  await expect.poll(visibleTooltip).toBeUndefined();
});

test("Tooltip can name an icon button", async () => {
  await render(
    <Tooltip kind="label" content="Zoom in">
      <button type="button">
        <svg aria-hidden="true" width="24" height="24" />
      </button>
    </Tooltip>,
  );
  await expect
    .element(page.getByRole("button", { name: "Zoom in" }))
    .toBeVisible();
  await expectAccessible();
});

/** Runs `read` after its children are in the page and before it is painted. */
function BeforePaint({
  read,
  children,
}: {
  readonly read: () => void;
  readonly children: ReactNode;
}) {
  useLayoutEffect(read, [read]);
  return children;
}

test("chart marks have their one tab stop before the first paint", async () => {
  const stops: number[] = [];
  const read = () => {
    stops.push(
      document.querySelectorAll('[data-storm-mark][tabindex="0"]').length,
    );
  };
  await render(
    <BeforePaint read={read}>
      <HoursChart />
    </BeforePaint>,
  );
  expect(stops[0]).toBe(1);
});

test("chart marks are one tab stop read with the arrow keys", async () => {
  await render(
    <>
      <HoursChart />
      <button type="button">After</button>
    </>,
  );
  await userEvent.keyboard("{Tab}");
  await expect.poll(visibleTooltip).toBe("Day 1: 2 hours");
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  await expect.poll(visibleTooltip).toBe("Day 3: 9 hours");
  expect(document.activeElement?.getAttribute("aria-label")).toBe(
    "Day 3: 9 hours",
  );
  await userEvent.keyboard("{Escape}");
  await expect.poll(visibleTooltip).toBeUndefined();
  await userEvent.keyboard("{Home}{ArrowLeft}");
  await expect.poll(visibleTooltip).toBe("Day 5: 7 hours");
  await userEvent.keyboard("{Tab}");
  await expect
    .element(page.getByRole("button", { name: "After" }))
    .toHaveFocus();
  await expect.poll(visibleTooltip).toBeUndefined();

  const third = page.getByRole("img", { name: "Day 3: 9 hours" });
  await userEvent.hover(third);
  await expect.poll(visibleTooltip).toBe("Day 3: 9 hours");
  await userEvent.unhover(third);
  await expect.poll(visibleTooltip).toBeUndefined();
  await tap(third.element());
  await expect.poll(visibleTooltip).toBe("Day 3: 9 hours");
});

test("PinnedMap places pins in map units and walks links and dots", async () => {
  await render(<TownMap />);
  const map = page.getByRole("group", {
    name: "The Frontier from above, with towns and camps",
  });
  const town = page.getByRole("link", { name: "Oakmere 93 chunks" });
  await expect.element(town).toHaveAttribute("href", "#oakmere");
  const box = map.element().getBoundingClientRect();
  expect(box.width / box.height).toBeCloseTo(16_000 / 10_400, 1);
  const dot = page
    .getByRole("img", { name: "CobbleFox's camp, 16 chunks" })
    .element()
    .getBoundingClientRect();
  expect((dot.left + dot.width / 2 - box.left) / box.width).toBeCloseTo(
    10_000 / 16_000,
    2,
  );

  await userEvent.keyboard("{Tab}");
  await expect.element(town).toHaveFocus();
  expect(visibleTooltip()).toBeUndefined();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await expect.poll(visibleTooltip).toBe("CobbleFox's camp, 16 chunks");
});

test("PinnedMap without pins is a described picture", async () => {
  await render(
    <PinnedMap src="data:," alt="Oakmere" bounds={{ width: 4, height: 3 }} />,
  );
  await expect
    .element(page.getByRole("img", { name: "Oakmere" }))
    .toBeInTheDocument();
  expect(page.getByRole("group").elements()).toHaveLength(0);
});

test("Carousel moves only when asked, wraps, and announces the slide", async () => {
  await render(<Highlights />);
  await expect
    .element(marker("1: Winter Vigil is on until Jan 1"))
    .toHaveAttribute("aria-current", "true");
  await expect.element(page.getByRole("status")).toHaveTextContent("");

  // Two quick presses add up.
  const next = page.getByRole("button", { name: "Next slide" }).element();
  if (!(next instanceof HTMLElement)) throw new TypeError("No next button");
  next.click();
  next.click();
  await expect
    .element(marker("3: Our busiest day yet"))
    .toHaveAttribute("aria-current", "true");
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("3 of 3: Our busiest day yet");
  next.click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("1 of 3: Winter Vigil is on until Jan 1");

  await userEvent.click(marker("2: MossyLantern forged a tier IV sword"));
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("2 of 3: MossyLantern forged a tier IV sword");
});

test("Carousel loads the first picture at once and the rest when needed", async () => {
  const picture = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  await render(
    <Carousel
      label="Highlights"
      slides={[
        {
          id: "a",
          title: "First",
          image: picture,
          imageSize: { width: 800, height: 300 },
        },
        { id: "b", title: "Second", image: picture },
      ]}
    />,
  );
  const [first, second] = document.querySelectorAll(".stormSlide > img");
  expect(first?.getAttribute("loading")).toBe("eager");
  expect(first?.getAttribute("fetchpriority")).toBe("high");
  expect(first?.getAttribute("width")).toBe("800");
  expect(first?.getAttribute("height")).toBe("300");
  expect(second?.getAttribute("loading")).toBe("lazy");
  expect(second?.getAttribute("fetchpriority")).toBe("auto");
  expect(second?.hasAttribute("width")).toBe(false);
});

test("Carousel drops its controls for one slide and shows late slides", async () => {
  const view = await render(<Carousel label="Highlights" slides={[]} />);
  expect(document.querySelector(".stormCarousel")).toBeNull();
  await view.rerender(
    <Carousel label="Highlights" slides={[{ id: "a", title: "Only one" }]} />,
  );
  await expect
    .element(page.getByRole("heading", { name: "Only one" }))
    .toBeVisible();
  expect(page.getByRole("button").elements()).toHaveLength(0);
});
