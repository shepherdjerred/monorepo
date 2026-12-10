import { describe, expect, it } from "vitest";
import type { PlayerFile } from "./player-data.ts";
import {
  buildRoster,
  crossCheck,
  renderCsv,
  type ArchivePlayers,
} from "./roster.ts";

const ALICE = "00000000-0000-4000-8000-000000000001";
const BOB = "00000000-0000-4000-8000-000000000002";
const CAROL = "00000000-0000-4000-8000-000000000003";

function player(uuid: string, name?: string): PlayerFile {
  return { uuid, name, firstPlayed: undefined };
}

function archive(
  id: string,
  date: string,
  players: PlayerFile[],
): ArchivePlayers {
  return { archive: { id, date, sha256: "0".repeat(64) }, players };
}

const archives = [
  archive("main-map2-2016-01-10", "2016-01-10", [
    player(ALICE, "AliceNew"),
    player(BOB, "Bob"),
  ]),
  archive("main-map1-2015-07-09", "2015-07-09", [player(ALICE, "AliceOld")]),
  archive("asterism-2016-02", "2016-02", [player(BOB)]),
];

describe("buildRoster", () => {
  it("records the oldest archive and the newest archived name, sorted by UUID", () => {
    expect(buildRoster(archives, [], [])).toEqual([
      {
        uuid: ALICE,
        name: "AliceNew",
        firstArchive: "main-map1-2015-07-09",
        forumName: undefined,
      },
      {
        uuid: BOB,
        name: "Bob",
        firstArchive: "main-map2-2016-01-10",
        forumName: undefined,
      },
    ]);
  });

  it("fails for a player no archive names", () => {
    expect(() =>
      buildRoster([archive("a-2015", "2015", [player(CAROL)])], [], []),
    ).toThrow(`No archive records a name for: ${CAROL}`);
  });

  it("fails for a player listed twice in one archive", () => {
    expect(() =>
      buildRoster(
        [archive("a-2015", "2015", [player(BOB, "Bob"), player(BOB, "Bob")])],
        [],
        [],
      ),
    ).toThrow("appears twice");
  });

  it("joins forum names by UUID, else by a unique archived name, keeping the oldest account", () => {
    const roster = buildRoster(
      archives,
      [
        { forumId: 9, forumName: "Bobby", uuid: BOB },
        { forumId: 3, forumName: "Bob_Forum", uuid: BOB },
        { forumId: 1, forumName: "AliceNew", uuid: undefined },
        { forumId: 5, forumName: "Stranger", uuid: CAROL },
      ],
      [],
    );
    expect(roster.map((row) => row.forumName)).toEqual([
      "AliceNew",
      "Bob_Forum",
    ]);
  });

  it("fails for a forum account without a UUID that matches no archived name", () => {
    expect(() =>
      buildRoster(
        archives,
        [{ forumId: 1, forumName: "Nobody", uuid: undefined }],
        [],
      ),
    ).toThrow("matches 0 archived names");
  });

  it("applies a reviewed name correction and rejects a stale one", () => {
    const odd = [archive("a-2015", "2015", [player(CAROL, "Carol ")])];
    expect(() => buildRoster(odd, [], [])).toThrow("not account names");
    const fixed = buildRoster(
      odd,
      [],
      [
        {
          uuid: CAROL,
          archived: "Carol ",
          name: "Carol",
          reason: "trailing space",
        },
      ],
    );
    expect(fixed[0]?.name).toBe("Carol");
    expect(() =>
      buildRoster(
        archives,
        [],
        [{ uuid: CAROL, archived: "Carol ", name: "Carol", reason: "x" }],
      ),
    ).toThrow("Stale name correction");
  });
});

describe("crossCheck", () => {
  const roster = buildRoster(archives, [], []);

  it("counts the distinct players each source names", () => {
    const checked = crossCheck(
      roster,
      [
        { uuid: ALICE, source: "homes.csv" },
        { uuid: ALICE, source: "homes.csv" },
        { uuid: BOB, source: "parcels.yml" },
      ],
      [],
    );
    expect([...checked]).toEqual([
      ["homes.csv", 1],
      ["parcels.yml", 1],
    ]);
  });

  it("lists every missing player with the sources that name it", () => {
    expect(() =>
      crossCheck(
        roster,
        [
          { uuid: CAROL, source: "shops.csv" },
          { uuid: CAROL, source: "creative.yml" },
        ],
        [],
      ),
    ).toThrow(
      `1 legacy player(s) are in no archive:\n  ${CAROL} (creative.yml, shops.csv)`,
    );
  });

  it("accepts a recorded exclusion and rejects a stale one", () => {
    const required = [{ uuid: CAROL, source: "heritage.yml" }];
    expect(() =>
      crossCheck(roster, required, [{ uuid: CAROL, reason: "server account" }]),
    ).not.toThrow();
    expect(() =>
      crossCheck(roster, required, [{ uuid: ALICE, reason: "wrong" }]),
    ).toThrow("Stale exclusions");
  });

  it("rejects a malformed UUID in a source", () => {
    expect(() =>
      crossCheck(roster, [{ uuid: "ALICE", source: "homes.csv" }], []),
    ).toThrow("not a lowercase UUID");
  });
});

describe("renderCsv", () => {
  it("writes provenance comments, the column header and one row per player", () => {
    const roster = buildRoster(
      archives,
      [{ forumId: 1, forumName: "Bob_Forum", uuid: BOB }],
      [],
    );
    expect(renderCsv(["provenance"], roster)).toBe(
      [
        "# provenance",
        "uuid,name,first_archive,forum_name",
        `${ALICE},AliceNew,main-map1-2015-07-09,`,
        `${BOB},Bob,main-map2-2016-01-10,Bob_Forum`,
        "",
      ].join("\n"),
    );
  });

  it("refuses a forum name that would break the CSV", () => {
    expect(() =>
      buildRoster(
        archives,
        [{ forumId: 1, forumName: "Bob, the builder", uuid: BOB }],
        [],
      ),
    ).toThrow("cannot be a CSV field");
  });
});
