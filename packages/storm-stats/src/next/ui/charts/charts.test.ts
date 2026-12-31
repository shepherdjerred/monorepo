import { describe, expect, test } from "vitest";
import { calendarYear } from "./calendar.ts";
import { stackColumns } from "./column-geometry.ts";
import { balanceFlow, layoutFlow } from "./flow-layout.ts";
import { lineRuns } from "./line-geometry.ts";
import { axisTicks, labelledIndices } from "./scale.ts";
import { alignSeries, formatFullDay } from "./time-series.ts";

const NAMES = { surplus: "Kept", shortfall: "Savings" };
const total = (nodes: readonly { readonly value: number }[]) =>
  nodes.reduce((sum, node) => sum + node.value, 0);

describe("axis ticks", () => {
  test.each([
    [
      [0, 0],
      [0, 1],
    ],
    [[3], [0, 1, 2, 3]],
    [[1], [0, 1]],
    [[97], [0, 50, 100]],
    [[2_450_000], [0, 1_000_000, 2_000_000, 3_000_000]],
    [[0.3], [0, 0.1, 0.2, 0.3]],
    [
      [-4, 8],
      [-5, 0, 5, 10],
    ],
    [[], [0, 1]],
  ])("of %j", (values, ticks) => {
    expect(axisTicks(values)).toEqual(ticks);
  });

  test("refuse a value that isn't a number", () => {
    expect(() => axisTicks([Number.NaN])).toThrow("finite");
  });

  test("label the ends and only as many as fit", () => {
    expect(labelledIndices(3, 300)).toEqual([0, 1, 2]);
    expect(labelledIndices(365, 300)).toEqual([0, 121, 243, 364]);
    expect(labelledIndices(1, 0)).toEqual([0]);
  });
});

describe("series", () => {
  test("a missing day and a null are gaps, not zeros", () => {
    const { days, rows } = alignSeries([
      {
        name: "A",
        points: [
          { day: "2026-12-31", value: 0 },
          { day: "2027-01-02", value: 5 },
        ],
      },
      { name: "B", points: [{ day: "2027-01-01", value: null }] },
    ]);
    expect(days).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(rows).toEqual([
      [0, null, 5],
      [null, null, null],
    ]);
    expect(lineRuns(rows[0] ?? [])).toEqual([
      [{ index: 0, value: 0 }],
      [{ index: 2, value: 5 }],
    ]);
    expect(formatFullDay("2026-12-31")).toBe("Dec 31, 2026");
  });

  test("weeks are seven days apart", () => {
    const points = [
      { day: "2026-11-02", value: 1 },
      { day: "2026-11-16", value: 2 },
    ];
    expect(alignSeries([{ name: "A", points }], 7).days).toEqual([
      "2026-11-02",
      "2026-11-09",
      "2026-11-16",
    ]);
    const off = [...points, { day: "2026-11-10", value: 3 }];
    expect(() => alignSeries([{ name: "A", points: off }], 7)).toThrow("week");
  });

  test("stacks add up and keep missing apart from zero", () => {
    expect(
      stackColumns(
        [
          [2, 0, null],
          [3, 0, null],
        ],
        3,
      ),
    ).toEqual([
      {
        parts: [
          { series: 0, from: 0, to: 2 },
          { series: 1, from: 2, to: 5 },
        ],
        total: 5,
        missing: false,
      },
      { parts: [], total: 0, missing: false },
      { parts: [], total: 0, missing: true },
    ]);
    expect(() => stackColumns([[-1]], 1)).toThrow("negative");
  });
});

describe("money flow", () => {
  const sources = [
    { name: "Quests", value: 900_000 },
    { name: "Votes", value: 100_000 },
    { name: "Nothing", value: 0 },
  ];

  test.each([
    ["more in than out", 400_000, "sinks", "Kept"],
    ["more out than in", 1_500_000, "sources", "Savings"],
  ] as const)("balances %s", (_name, spent, side, added) => {
    const flow = balanceFlow(sources, [{ name: "Shop", value: spent }], NAMES);
    expect(total(flow.sources)).toBe(total(flow.sinks));
    expect(flow.total).toBe(Math.max(1_000_000, spent));
    expect(flow[side].at(-1)).toMatchObject({ name: added, balance: true });
  });

  test("adds nothing when the sides already match", () => {
    const flow = balanceFlow(
      [{ name: "A", value: 0.3 }],
      [
        { name: "B", value: 0.1 },
        { name: "C", value: 0.2 },
      ],
      NAMES,
    );
    expect([...flow.sources, ...flow.sinks].some((node) => node.balance)).toBe(
      false,
    );
  });

  test("draws every link at one scale, filling the total", () => {
    const layout = layoutFlow(
      balanceFlow(sources, [{ name: "Shop", value: 1_000_000 }], NAMES),
    );
    const [quests, votes] = layout.sources;
    expect(quests?.thickness).toBeCloseTo(layout.totalHeight * 0.9);
    expect(votes?.thickness).toBeCloseTo(layout.totalHeight * 0.1);
    for (const side of [layout.sources, layout.sinks]) {
      const widths = side.reduce((sum, node) => sum + node.thickness, 0);
      expect(widths).toBeCloseTo(layout.totalHeight);
    }
    // Names never overlap, however small the amounts.
    expect((votes?.slotTop ?? 0) - (quests?.slotTop ?? 0)).toBeGreaterThan(36);
  });

  test("keeps a tiny amount visible and refuses a negative one", () => {
    const flow = balanceFlow(
      [
        { name: "Big", value: 1_000_000 },
        { name: "Tiny", value: 1 },
      ],
      [],
      NAMES,
    );
    expect(layoutFlow(flow).sources[1]?.thickness).toBe(1);
    expect(() => balanceFlow([{ name: "X", value: -1 }], [], NAMES)).toThrow(
      "X",
    );
  });
});

test("a calendar year starts in the right place", () => {
  const year = calendarYear(2026);
  expect(year.days).toHaveLength(365);
  // Jan 1, 2026 is a Thursday.
  expect(year.days[0]).toEqual({ day: "2026-01-01", week: 0, weekday: 3 });
  expect(year.weeks).toBe(53);
  expect(year.months[1]).toEqual({ name: "Feb", week: 4 });
  expect(calendarYear(2028).days).toHaveLength(366);
});
