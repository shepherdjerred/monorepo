import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { PlayerDirectoryRow } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { DEFAULT_PLAYERS_QUERY } from "./router.ts";
import {
  buildPageList,
  PlayersPagination,
  type PageListItem,
} from "./views/players-pagination.tsx";
import { PlayersDirectoryTable } from "./views/players-directory-table.tsx";

function summarize(items: readonly PageListItem[]): string {
  return items
    .map((item) => (item.kind === "page" ? String(item.page) : "…"))
    .join(" ");
}

describe("players page list", () => {
  test("a single page lists only page 1", () => {
    expect(summarize(buildPageList(1, 1))).toBe("1");
    expect(summarize(buildPageList(1, 0))).toBe("1");
  });

  test("a few pages are all listed without ellipses", () => {
    expect(summarize(buildPageList(1, 2))).toBe("1 2");
    expect(summarize(buildPageList(3, 5))).toBe("1 2 3 4 5");
    expect(summarize(buildPageList(1, 5))).toBe("1 2 3 4 5");
    expect(summarize(buildPageList(4, 7))).toBe("1 2 3 4 5 6 7");
  });

  test("many pages near the start keep the first pages and elide the tail", () => {
    expect(summarize(buildPageList(1, 40))).toBe("1 2 3 … 40");
    expect(summarize(buildPageList(3, 40))).toBe("1 2 3 4 5 … 40");
    expect(summarize(buildPageList(5, 40))).toBe("1 2 3 4 5 6 7 … 40");
  });

  test("many pages in the middle show both ellipses around current ±2", () => {
    const items = buildPageList(20, 40);
    expect(summarize(items)).toBe("1 … 18 19 20 21 22 … 40");
    expect(
      items.filter((item) => item.kind === "gap").map((item) => item.key),
    ).toEqual(["gap-start", "gap-end"]);
  });

  test("many pages near the end keep the last pages and elide the head", () => {
    expect(summarize(buildPageList(40, 40))).toBe("1 … 38 39 40");
    expect(summarize(buildPageList(37, 40))).toBe("1 … 35 36 37 38 39 40");
    expect(summarize(buildPageList(36, 40))).toBe("1 … 34 35 36 37 38 39 40");
  });
});

describe("players pagination", () => {
  test("marks the current page and links neighbours with the active query", () => {
    const html = renderToStaticMarkup(
      <PlayersPagination
        label="Pagination"
        page={2}
        totalPages={12}
        queryParams={{ ...DEFAULT_PLAYERS_QUERY, q: "storm", page: 2 }}
      />,
    );
    expect(html).toContain('<nav aria-label="Pagination"');
    expect(html).toMatch(/href="[^"]*page=2[^"]*"[^>]*aria-current="page"/u);
    expect(html.match(/aria-current="page"/gu)).toHaveLength(1);
    expect(html).toContain("Prev");
    expect(html).toContain("Next");
    expect(html).toMatch(/href="\/players\?[^"]*q=storm[^"]*page=3/u);
    expect(html).toContain("…");
  });

  test("omits Prev on the first page and Next on the last page", () => {
    const first = renderToStaticMarkup(
      <PlayersPagination
        label="Pagination"
        page={1}
        totalPages={2}
        queryParams={DEFAULT_PLAYERS_QUERY}
      />,
    );
    expect(first).not.toContain("Prev");
    expect(first).toContain("Next");

    const last = renderToStaticMarkup(
      <PlayersPagination
        label="Pagination"
        page={2}
        totalPages={2}
        queryParams={{ ...DEFAULT_PLAYERS_QUERY, page: 2 }}
      />,
    );
    expect(last).toContain("Prev");
    expect(last).not.toContain("Next");
  });
});

describe("players directory table cells", () => {
  const row: PlayerDirectoryRow = {
    uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5",
    name: "Notch",
    skinHash: null,
    nickname: null,
    online: false,
    activityIndex: 3.2,
    activityGroup: "regular",
    primaryGroup: "default",
    platform: "java",
    clientVersion: "26.3",
    connectedMs: 3_600_000,
    activeMs: 1_800_000,
    sessionsCount: 4,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-11-30T00:00:00.000Z",
    primaryWorld: "world",
    primaryMode: "survival",
    crystals: 1234,
    townName: "Altaria",
    townKind: "camp",
    powerLevel: 900,
    pvpKills: 9,
    pvpDeaths: 3,
    advancementsCount: 42,
    rwfWins: 12,
    questPoints: 180,
    blocksMined: 25_000,
    pingAvgMs: null,
  };

  test("shows the camp suffix, kills-first PvP cell and gold crystals tag", () => {
    const html = renderToStaticMarkup(
      <PlayersDirectoryTable
        rows={[row]}
        caption="Players directory (1 total)"
        isStaff={false}
        directionFor={vi.fn()}
        onSort={vi.fn()}
      />,
    );
    expect(html).toContain('Altaria <span class="players-muted">(Camp)</span>');
    // The PvP column sorts by kills, so kills lead and K/D is secondary.
    expect(html).toContain("<span>PvP Kills</span>");
    expect(html).not.toContain("PvP K/D");
    expect(html).toContain('<span class="players-kd-ratio">9</span>');
    expect(html).toContain('<span class="players-kd-split">K/D 3.00</span>');
    expect(html).toContain('<span class="pill pill-gold">1,234</span>');
    expect(html.match(/<th scope="col"/gu)).toHaveLength(11);
    expect(html.match(/<th scope="col"[^>]*><button/gu)).toHaveLength(9);
    expect(html).not.toContain("Network");
  });

  test("the staff query cohort trims progression columns and merges network", () => {
    const html = renderToStaticMarkup(
      <PlayersDirectoryTable
        rows={[
          {
            ...row,
            staff: {
              countryCode: "US",
              countryName: "United States",
              lastJoinAddress: "play.ts-mc.net",
              bouncesCount: 2,
            },
          },
        ]}
        caption="Matched query cohort (1 player)"
        isStaff
        cohort
        directionFor={vi.fn()}
        onSort={vi.fn()}
      />,
    );
    expect(html).not.toContain("Crystals");
    expect(html).not.toContain("Skill Power");
    expect(html).not.toContain("PvP Kills");
    expect(html).toContain(
      '<div class="mono-code panel-subtitle">play.ts-mc.net</div>',
    );
    expect(html.match(/<th scope="col"/gu)).toHaveLength(10);
  });
});
