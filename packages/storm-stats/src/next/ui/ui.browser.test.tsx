import { useState } from "react";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { Loaded } from "@shepherdjerred/loaded";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { DataPanel } from "./data-panel.tsx";
import { ItemLink, PlayerLink, TownLink } from "./entity-links.tsx";
import { NotBuiltYet } from "./not-built.tsx";
import { SideNavLayout, sectionGroup } from "./page-sections.tsx";
import { Picture } from "./picture.tsx";
import { QueryRegion } from "./query-region.tsx";
import { EmptyState } from "./states.tsx";

const ID = "57040000-0000-4000-8000-000000000002";
const link = (name: string) => page.getByRole("link", { name, exact: true });

const COVERAGE = {
  "/api/v1/coverage": {
    body: { countedSince: { trades: "2026-11-03T20:00:00Z" } },
  },
};

test("a data panel says when counting began and hides without data", async () => {
  await openSite("/", {
    answers: COVERAGE,
    part: (
      <>
        <DataPanel title="Trades" hasData countedSince="trades">
          Sample
        </DataPanel>
        <DataPanel title="Votes" hasData countedSince="votes">
          Sample
        </DataPanel>
        <DataPanel title="Hidden" hasData={false} countedSince="trades">
          Sample
        </DataPanel>
      </>
    ),
  });
  await expect
    .element(page.getByRole("region", { name: "Trades" }))
    .toHaveTextContent("TradesCounted since Nov 3, 2026Sample");
  await expect
    .element(page.getByRole("region", { name: "Votes" }))
    .toHaveTextContent("VotesSample");
  expect(page.getByText("Hidden").query()).toBeNull();
  await expectAccessible();
});

test("links name and open a player, a town and an item", async () => {
  const router = await openSite("/", {
    part: (
      <Panel title="Links">
        <PlayerLink uuid={ID} name="Sample" />
        <PlayerLink uuid={ID} name={null} />
        <TownLink name="Example Town" />
        <ItemLink id="oak_log" />
        <ItemLink id="tnt" name="TNT" picture="brand/favicon-48.png" />
        <Picture file="brand/favicon-48.png" size={32} slot />
      </Panel>
    ),
  });
  await expect.element(link("Sample")).toHaveAttribute("href", `/player/${ID}`);
  // A player without a known name never shows their id.
  await expect.element(link("Unknown player")).toBeVisible();
  await expect
    .element(link("Example Town"))
    .toHaveAttribute("href", "/towns/Example%20Town");
  await expect
    .element(link("Oak log"))
    .toHaveAttribute("href", "/items/oak_log");
  await expectAccessible();
  // Pictures load, and add nothing to a link's name.
  for (const picture of document.querySelectorAll<HTMLImageElement>("main img"))
    await expect.poll(() => picture.naturalWidth).toBe(48);
  await link("TNT").click();
  await expect.poll(() => router.state.location.href).toBe("/items/tnt");
});

function Region({ start }: { readonly start: Loaded<string> }) {
  const [state, setState] = useState(start);
  return (
    <Panel title="Towns">
      <QueryRegion
        label="Loading towns"
        query={{
          state,
          refetch: () => {
            setState(Loaded.done("Fresh towns"));
          },
        }}
      >
        {(text) => (text === "" ? <EmptyState>No towns.</EmptyState> : text)}
      </QueryRegion>
    </Panel>
  );
}

test.each([
  ["loading", Loaded.loading(), "Loading towns…"],
  ["empty", Loaded.done(""), "No towns."],
  ["shown", Loaded.done("Sample towns"), "Sample towns"],
])("a region that is %s", async (_name, start, text) => {
  await openSite("/", { part: <Region start={start} /> });
  await expect.element(page.getByText(text)).toBeVisible();
  await expectAccessible();
});

test("a region that failed can be tried again", async () => {
  await openSite("/", {
    part: <Region start={Loaded.failed(new Error("Sample failure"))} />,
  });
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expectAccessible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.element(page.getByText("Fresh towns")).toBeVisible();
});

test("a region keeps old data after a failed refresh, and says so", async () => {
  await openSite("/", {
    part: (
      <Region
        start={Loaded.degraded("Older towns", [
          { path: [], error: new Error("Sample failure") },
        ])}
      />
    ),
  });
  await expect.element(page.getByText("Older towns")).toBeVisible();
  await expect
    .element(page.getByText("These numbers may be out of date."))
    .toBeVisible();
  await expectAccessible();
});

test("a section's picture is in the side list, but not in the phone's row", async () => {
  const picture = "brand/favicon-48.png";
  await page.viewport(1280, 900);
  await openSite("/adventure", {
    part: (
      <SideNavLayout
        title="Sample"
        groups={[
          sectionGroup(
            "/adventure",
            [
              { id: "shards", label: "With", picture },
              { id: "quests", label: "Without" },
            ],
            { label: "All of it", picture },
          ),
        ]}
      >
        <Panel title="Sample">Sample</Panel>
      </SideNavLayout>
    ),
  });
  await expect
    .element(link("With"))
    .toHaveAttribute("href", "/adventure#shards");
  await expect.element(link("Without")).toBeVisible();
  const pictures = [
    ...document.querySelectorAll<HTMLImageElement>(".statsSideNav img"),
  ];
  expect(pictures.map((image) => image.closest("a")?.textContent)).toEqual([
    "All of it",
    "With",
  ]);
  for (const image of pictures) {
    await expect.poll(() => image.naturalWidth).toBe(48);
    expect(image.getBoundingClientRect().width).toBe(18);
  }
  await expectAccessible();
  await page.viewport(390, 844);
  await expect.element(link("With")).toBeVisible();
  expect(pictures.map((image) => image.checkVisibility())).toEqual([
    false,
    false,
  ]);
});

const ROW_SECTIONS = Array.from({ length: 20 }, (_, index) => ({
  id: `part-${String(index)}`,
  label: `Sample part ${String(index)}`,
}));

const openLongList = () =>
  openSite("/adventure#part-15", {
    part: (
      <SideNavLayout
        title="Sample"
        groups={[sectionGroup("/adventure", ROW_SECTIONS)]}
      >
        <Panel title="Sample">Sample</Panel>
      </SideNavLayout>
    ),
  });

/** Whether a link sits wholly inside the row that scrolls. */
function inRow(name: string) {
  const row = document.querySelector(".statsSideNav");
  const shown = link(name).query();
  if (row === null || shown === null) return false;
  const outer = row.getBoundingClientRect();
  const inner = shown.getBoundingClientRect();
  return inner.left >= outer.left && inner.right <= outer.right;
}

test("a phone's row is scrolled to the current section", async () => {
  await page.viewport(390, 844);
  const router = await openLongList();
  await expect.element(link("Sample part 15")).toBeVisible();
  await expect.poll(() => inRow("Sample part 15")).toBe(true);
  expect(inRow("Everything")).toBe(false);
  expect(window.scrollY).toBe(0);
  expect(document.activeElement).toBe(document.body);

  await router.navigate({ href: "/adventure#part-1", resetScroll: false });
  await expect.poll(() => inRow("Sample part 1")).toBe(true);
  expect(window.scrollY).toBe(0);
  await expectAccessible();
});

test("a list that only later becomes a row still shows the current one", async () => {
  // As when the page is measured before it has its narrow layout.
  await page.viewport(1200, 844);
  await openLongList();
  await expect.element(link("Sample part 15")).toBeVisible();
  await page.viewport(390, 844);
  await expect.poll(() => inRow("Sample part 15")).toBe(true);
  expect(inRow("Everything")).toBe(false);
});

test("a part that isn't built says so", async () => {
  await openSite("/", { part: <NotBuiltYet title="Sample part" /> });
  await expect.element(page.getByText("Sample part")).toBeVisible();
  await expect.element(page.getByText("Not built yet")).toBeVisible();
  await expectAccessible();
});
