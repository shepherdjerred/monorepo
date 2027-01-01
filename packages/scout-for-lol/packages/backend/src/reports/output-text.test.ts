import { describe, expect, test } from "vitest";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import type {
  ReportQueryResult,
  ReportResultRow,
} from "#src/reports/query/query-types.ts";
import { renderReportOutput } from "#src/reports/output.ts";
import { testAccountId } from "#src/testing/test-ids.ts";

const TITLE = "Weekly";
const THIN_NOTE = "Fewer than 10 games — treat this rate as indicative only.";

function query(render: string) {
  return (
    "SELECT COUNT(*) AS games, AVG(win::INT) AS win_rate FROM match_participants " +
    "WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY " +
    `GROUP BY player ORDER BY games DESC RENDER ${render}`
  );
}

function row(
  alias: string,
  games: number,
  winRate: number | null,
  extra: Partial<ReportResultRow> = {},
): ReportResultRow {
  return {
    label: alias,
    dimensions: [alias],
    keys: [alias],
    mentionIdentity: null,
    values: [
      { column: "games", value: games },
      { column: "win_rate", value: winRate },
    ],
    ...extra,
  };
}

function result(
  render: string,
  rows: ReportResultRow[],
  games: number[] = [],
): ReportQueryResult {
  return {
    plan: compileScoutQl(query(render)),
    columns: ["label", "games", "win_rate"],
    rows,
    rowsScanned: rows.length,
    range: {
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2026-01-31T00:00:00.000Z"),
    },
    ...(games.length === 0
      ? {}
      : {
          evidence: games.map((count, index) => ({
            label: rows[index]?.label ?? "",
            games: count,
            values: [],
          })),
        }),
  };
}

async function content(
  input: ReportQueryResult,
  playerDiscordIds?: Map<number, string>,
): Promise<string> {
  const output = await renderReportOutput({
    title: TITLE,
    result: input,
    startedAt: new Date("2026-02-01T00:00:00.000Z"),
    ...(playerDiscordIds === undefined ? {} : { playerDiscordIds }),
  });
  expect(output.image).toBeNull();
  return output.content;
}

function ranked(alias: string, playerId: number): ReportResultRow {
  return row(alias, 20, 0.5, {
    mentionIdentity: {
      kind: "player",
      playerId,
      alias,
      discordId: testAccountId(playerId.toString()),
    },
  });
}

describe("renderReportOutput text reports", () => {
  test.each(["table", "list", "leaderboard"])(
    "says so when a %s report has no rows",
    async (render) => {
      await expect(content(result(render, []))).resolves.toBe(
        "**Weekly**\nNo rows matched this report.",
      );
    },
  );

  test("leaves the count of games to the Games column, and a missing value as a dash", async () => {
    const text = await content(
      result("table", [row("Alpha", 12, 0.75), row("Bravo", 1, null)], [12, 1]),
    );
    expect(text).toContain("Player | Games | Win Rate");
    expect(text).toContain("Alpha | 12 | 75.0%\n");
    expect(text).toContain("Bravo | 1 | —");
  });

  test("warns when a percentage rests on fewer than 10 games", async () => {
    const text = await content(result("list", [row("Alpha", 1, 1)], [1]));
    expect(text).toBe(
      `**Weekly**\n- Alpha: Games: 1, Win Rate: 100.0%\n\n${THIN_NOTE}`,
    );
  });

  test.each(["table", "list"])(
    "keeps the count in a %s whose Games column counts only some of them",
    async (render) => {
      const text = await content(result(render, [row("Alpha", 5, 0.75)], [12]));
      expect(text).toContain("75.0% (Based on 12 games)");
    },
  );

  test("does not warn when every rate has enough games", async () => {
    const text = await content(result("list", [row("Alpha", 40, 0.5)], [40]));
    expect(text).not.toContain(THIN_NOTE);
  });

  test("fails loudly on a value with no matching column", async () => {
    const broken = row("Alpha", 3, 0.5, {
      values: [{ column: "kills", value: 3 }],
    });
    await expect(content(result("list", [broken]))).rejects.toThrow(
      "Missing report column kills",
    );
  });

  test("mentions only the top ranks of a leaderboard", async () => {
    const text = await content(
      result("leaderboard WITH (mentions = 1)", [
        ranked("Alpha", 1),
        ranked("Bravo", 2),
      ]),
      new Map([
        [1, "111111111111111111"],
        [2, "222222222222222222"],
      ]),
    );
    expect(text).toContain("1. <@111111111111111111> — Games: 20");
    expect(text).toContain("2. Bravo — Games: 20");
  });

  test("does not ping a player who has been unlinked since the snapshot", async () => {
    const text = await content(
      result("leaderboard", [ranked("Alpha", 1)]),
      new Map(),
    );
    expect(text).toContain("1. Alpha —");
    expect(text).not.toContain("<@");
  });
});

describe("renderReportOutput chart reports", () => {
  const PNG_SIGNATURE = [137, 80, 78, 71];

  test.each([
    [
      "bar_chart WITH (y = games, sort = asc, orientation = horizontal)",
      "report-bar-chart.png",
      "Weekly",
    ],
    [
      "line_chart WITH (y = games, sort = desc, smooth = true, title = 'Form')",
      "report-line-chart.png",
      "Form",
    ],
  ])(
    "renders %s as a titled PNG",
    async (render, filename, title) => {
      const output = await renderReportOutput({
        title: TITLE,
        result: result(render, [row("Alpha", 12, 0.75), row("Bravo", 3, 0.2)]),
        startedAt: new Date("2026-02-01T00:00:00.000Z"),
      });
      expect(output.content).toBe(`**${title}**`);
      expect(output.image?.filename).toBe(filename);
      expect([...(output.image?.data.subarray(0, 4) ?? [])]).toEqual(
        PNG_SIGNATURE,
      );
    },
    30_000,
  );
});
