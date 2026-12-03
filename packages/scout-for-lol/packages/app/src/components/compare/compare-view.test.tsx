import { QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { CompareUnavailable } from "#src/components/compare/compare-states.tsx";
import { CompareView } from "#src/components/compare/compare-view.tsx";
import { compareFixture } from "#src/lib/compare/compare-fixtures.ts";
import type { CompareData } from "#src/lib/compare/compare.ts";
import { TRPCProvider } from "#src/lib/query/trpc.ts";
import {
  createStoryQueryClient,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";

function render(element: React.ReactElement): string {
  const queryClient = createStoryQueryClient([]);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={storyTrpcClient} queryClient={queryClient}>
        <MemoryRouter>{element}</MemoryRouter>
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

function text(html: string): string {
  return html
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/g, " ");
}

function view(overrides?: Partial<CompareData>) {
  const html = render(<CompareView data={compareFixture(overrides)} />);
  return { html, words: text(html) };
}

describe("CompareView", () => {
  test("opens on the two people and how they stand", () => {
    const { words, html } = view();
    expect(words).toContain("You and RiverQuartz");
    expect(words).toContain(
      "RiverQuartz is one division ahead. You've won 6 of 9 together.",
    );
    expect(words).toContain("Emerald II, 64 LP");
    expect(words).toContain("Emerald I, 22 LP");
    expect(html).toContain('href="/players/3"');
    expect(html).toContain('href="/players/7"');
    expect(html).toContain('aria-label="Change Northstar for another player"');
    expect(html).toContain(
      'aria-label="Change RiverQuartz for another player"',
    );
  });

  test("puts the rank gap on one track", () => {
    const { words, html } = view();
    expect(words).toContain("RiverQuartz is 58 LP ahead");
    expect(words).toContain("64 LP");
    expect(words).toContain("22 LP");
    expect(html).toContain("Northstar is at 64 LP and RiverQuartz at 22 LP");
  });

  test("shows each person's last games and who won more", () => {
    const { words } = view();
    expect(words).toContain("RiverQuartz won one more of the last 20");
    expect(words).toContain("Won 12 of 20");
    expect(words).toContain("Won 13 of 20");
  });

  test("shows how often each was ahead at 15 minutes", () => {
    const { words, html } = view();
    expect(words).toContain("In lane");
    expect(words).toContain(
      "RiverQuartz is ahead at 15 minutes a little more often",
    );
    expect(words).toContain("Ahead in 11 of 19 lane games");
    expect(words).toContain("Ahead in 8 of 13 lane games");
    expect(words).toContain("58%");
    expect(words).toContain("62%");
    expect(html).toContain("Northstar: ahead at 15 minutes in 58%");
  });

  test("leaves the lane section out, with no note, while the lake has no lane data", () => {
    const { words } = view({ lane: { status: "unavailable" } });
    expect(words).not.toContain("In lane");
    expect(words).not.toMatch(/lane data|not available|rebuild/i);
    expect(words).toContain("Lately");
  });

  test("lists the games together behind a link, each to its match", () => {
    const { words, html } = view();
    expect(words).toContain("Won 6 of 9 on the same team");
    expect(words).toContain("See those 9 games");
    expect(html).toContain('href="/players/3/matches/NA1_5600000000"');
    expect(html).toContain("9 games together: 6 wins and 3 losses.");
  });

  test("gives the score against each other", () => {
    const { words, html } = view();
    expect(words).toContain("Against each other");
    expect(words).toContain("3 games on opposite teams.");
    expect(html).toContain("Northstar 1, RiverQuartz 2.");
  });

  test("shows whole-number rates, game counts and the small sample note", () => {
    const { words, html } = view();
    expect(words).toContain("Champions you both play");
    expect(words).toContain("61%");
    expect(words).toContain("65%");
    expect(words).toContain("41 games");
    expect(words).toContain("34 games");
    expect(words).toContain("33%");
    expect(words).toContain("3 games");
    expect(words.match(/Small sample/g)).toHaveLength(1);
    expect(words).not.toContain("61.0%");
    expect(html).toContain('href="/champions/103"');
    expect(html).toContain('href="/champions/222"');
  });

  test("hides the sections that have nothing to show", () => {
    const { words } = view({
      against: [],
      champions: [],
      together: { games: 0, wins: 0, matches: [] },
    });
    expect(words).not.toContain("Against each other");
    expect(words).not.toContain("Champions you both play");
    expect(words).not.toContain("Together");
    expect(words).toContain("Rank");
    expect(words).toContain("Lately");
  });

  test("leaves the rank section out while someone has no rank", () => {
    const data = compareFixture();
    const { words } = view({ right: { ...data.right, rank: null } });
    expect(words).not.toContain("LP ahead");
    expect(words).not.toContain("Emerald I, 22 LP");
    expect(words).not.toContain("Unranked");
  });

  test("says none of what the page is for", () => {
    const { words } = view();
    expect(words).not.toMatch(/how you do together|put two players/i);
  });
});

describe("CompareUnavailable", () => {
  test("says what is wrong and links back to the players", () => {
    const html = render(
      <CompareUnavailable title="These players were not found" />,
    );
    expect(text(html)).toContain("These players were not found");
    expect(html).toContain('href="/players"');
  });
});
