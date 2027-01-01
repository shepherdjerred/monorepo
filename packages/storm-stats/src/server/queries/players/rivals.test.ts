import { expect, test } from "vitest";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { playersReads } from "@shepherdjerred/storm-stats/server/next/players.ts";
import {
  PlayerPageRivalsSchema,
  type PlayerPageRivals,
} from "@shepherdjerred/storm-stats/shared/next/players-rivals.ts";
import { testDatabase } from "./test-visits.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const NOBODY: PlayerPageRivals = {
  since: "2026-11-25T08:00:00.000Z",
  rivals: [],
  playsMost: [],
};
const BEFORE_RECORDS = "2026-10-01T20:00:00.000Z";

const { store, send, play } = testDatabase(NOW);

const read = playersReads.find(({ path }) => path.endsWith("/rivals"));

function ask(uuid: string): PlayerPageRivals {
  const result = store().read((db) =>
    read?.read({
      db,
      now: NOW,
      params: { id: uuid },
      query: new URLSearchParams(),
      viewer: "public",
    }),
  );
  if (result?.status !== 200) throw new Error("No answer");
  return PlayerPageRivalsSchema.parse(result.body);
}

let sent = 0;
/** The whole list of who has the setting on, newer than the last one. */
function optIn(...people: readonly { uuid: string }[]): void {
  sent += 1;
  send({
    events: [
      {
        type: "shared_play_optins",
        eventId: crypto.randomUUID(),
        occurredAt: new Date(NOW.getTime() + sent * 1000).toISOString(),
        playerUuids: people.map(({ uuid }) => uuid),
      },
    ],
  });
}

type Person = { readonly uuid: string; readonly name: string };

type Play = {
  readonly day?: string;
  readonly world?: "frontier" | "world" | "skylands";
  readonly mode?: "survival" | "rwf";
  readonly away?: boolean;
};

/** `hours` of one day from noon Pacific, in intervals of half an hour. */
function playing(
  who: Person,
  hours: number,
  {
    day = "2026-12-18",
    world = "frontier",
    mode = "survival",
    away = false,
  }: Play = {},
): void {
  const noon = Date.parse(`${day}T20:00:00.000Z`);
  const sessionId = crypto.randomUUID();
  const half = 1_800_000;
  send({
    events: Array.from({ length: hours * 2 }, (_, index) => ({
      type: "session_interval" as const,
      eventId: crypto.randomUUID(),
      occurredAt: new Date(noon + index * half).toISOString(),
      intervalEnd: new Date(noon + (index + 1) * half).toISOString(),
      sessionId,
      playerUuid: who.uuid,
      playerName: who.name,
      world,
      mode,
      connectedMs: half,
      activeMs: away ? 0 : half,
      pingMs: null,
    })),
  });
}

function kills(
  killer: Person,
  victim: Person,
  times: number,
  at = "2026-12-18T20:00:00.000Z",
): void {
  send({
    events: [
      {
        type: "rwf_kills",
        eventId: crypto.randomUUID(),
        occurredAt: "2026-12-18T20:00:00.000Z",
        kills: Array.from({ length: times }, (_, sequence) => ({
          matchId: crypto.randomUUID(),
          sequence,
          at,
          killer: { playerUuid: killer.uuid },
          victim: { playerUuid: victim.uuid },
          killerKit: null,
          cause: "sword",
        })),
      },
    ],
  });
}

const person = (name: string) => play(name, "2026-12-18T20:00:00.000Z");

/** Two people who played together for three hours and fought seven times. */
function pair() {
  const aspen = person("Aspen_Sample");
  const birch = person("Birch_Sample");
  playing(aspen, 3);
  playing(birch, 3);
  kills(aspen, birch, 6);
  kills(birch, aspen, 1);
  return { aspen, birch };
}

test("only one has the setting on: nothing about either", () => {
  const { aspen, birch } = pair();
  optIn(aspen);
  expect(ask(aspen.uuid)).toEqual(NOBODY);
  expect(ask(birch.uuid)).toEqual(NOBODY);
});

test("both have it on: each sees the other, from their own side", () => {
  const { aspen, birch } = pair();
  optIn(aspen, birch);
  expect(ask(aspen.uuid)).toEqual({
    since: NOBODY.since,
    rivals: [
      {
        uuid: birch.uuid,
        name: "Birch_Sample",
        skinHash: null,
        wins: 6,
        losses: 1,
      },
    ],
    playsMost: [
      { uuid: birch.uuid, name: "Birch_Sample", skinHash: null, hours: 3 },
    ],
  });
  expect(ask(birch.uuid).rivals[0]).toMatchObject({ wins: 1, losses: 6 });
});

test("turning it off counts on the very next read", () => {
  const { aspen, birch } = pair();
  optIn(aspen, birch);
  expect(ask(aspen.uuid).rivals).toHaveLength(1);
  optIn(aspen);
  expect(ask(aspen.uuid)).toEqual(NOBODY);
  expect(ask(birch.uuid)).toEqual(NOBODY);
  expect(read?.live).toBe(true);
});

test("someone unlisted is never named, and has no lists of their own", () => {
  const { aspen, birch } = pair();
  const gone = play("Old_Timer", BEFORE_RECORDS);
  const unnamed = person("Unknown player");
  const owner = { uuid: OWNER_PLAYER_UUID, name: "Excluded" };
  for (const other of [gone, unnamed, owner]) {
    playing(other, 5, { day: "2026-12-17" });
    playing(aspen, 5, { day: "2026-12-17" });
    kills(other, aspen, 9);
  }
  optIn(aspen, birch, unnamed, owner, gone);
  // `gone` now has time on the server, but no visit since records began.
  store().read((db) =>
    db
      .query(
        "UPDATE sessions SET started_at = ?1, ended_at = ?1 WHERE player_uuid = ?2",
      )
      .run(BEFORE_RECORDS, gone.uuid),
  );
  expect(ask(aspen.uuid).rivals.map(({ name }) => name)).toEqual([
    "Birch_Sample",
  ]);
  expect(ask(aspen.uuid).playsMost.map(({ name }) => name)).toEqual([
    "Birch_Sample",
  ]);
  expect(ask(gone.uuid)).toEqual(NOBODY);
});

test("a pair with no fights still plays together, and the other way round", () => {
  const aspen = person("Aspen_Sample");
  const birch = person("Birch_Sample");
  const cedar = person("Cedar_Sample");
  playing(aspen, 2);
  playing(birch, 2);
  kills(aspen, cedar, 2);
  optIn(aspen, birch, cedar);
  expect(ask(aspen.uuid).playsMost.map(({ name }) => name)).toEqual([
    "Birch_Sample",
  ]);
  expect(ask(aspen.uuid).rivals.map(({ name }) => name)).toEqual([
    "Cedar_Sample",
  ]);
  expect(ask(birch.uuid).rivals).toEqual([]);
  expect(ask(cedar.uuid).playsMost).toEqual([]);
});

test("time away, at Spawn, in a match or on another day isn't together", () => {
  const aspen = person("Aspen_Sample");
  const away = person("Away_Sample");
  const spawn = person("Spawn_Sample");
  const match = person("Match_Sample");
  const apart = person("Apart_Sample");
  playing(aspen, 4);
  playing(aspen, 4, { day: "2026-12-16", world: "world" });
  playing(away, 4, { away: true });
  playing(spawn, 4, { day: "2026-12-16", world: "world" });
  playing(match, 4, { mode: "rwf" });
  playing(apart, 4, { world: "skylands" });
  playing(apart, 4, { day: "2026-12-17" });
  optIn(aspen, away, spawn, match, apart);
  expect(ask(aspen.uuid).playsMost).toEqual([]);
  expect(ask(spawn.uuid).playsMost).toEqual([]);
  expect(ask(match.uuid).playsMost).toEqual([]);
});

test("hours are the last 30 days; fights are since records began", () => {
  const aspen = person("Aspen_Sample");
  const birch = person("Birch_Sample");
  // Today is December 20 in Pacific time, so the 30 days start November 21.
  for (const who of [aspen, birch]) {
    playing(who, 2, { day: "2026-11-21" });
    playing(who, 5, { day: "2026-11-20" });
  }
  kills(aspen, birch, 2, "2026-11-26T20:00:00.000Z");
  kills(aspen, birch, 9, "2026-11-20T20:00:00.000Z");
  optIn(aspen, birch);
  expect(ask(aspen.uuid).playsMost[0]?.hours).toBe(2);
  expect(ask(aspen.uuid).rivals[0]).toMatchObject({ wins: 2, losses: 0 });
});

test("the three with the most hours, rounded, and no count of the rest", () => {
  const aspen = person("Aspen_Sample");
  const others = [1, 2, 3, 4].map((hours) => {
    const other = person(`Friend_${String(hours)}`);
    playing(other, hours);
    return other;
  });
  playing(aspen, 4);
  optIn(aspen, ...others);
  expect(
    ask(aspen.uuid).playsMost.map(({ name, hours }) => [name, hours]),
  ).toEqual([
    ["Friend_4", 4],
    ["Friend_3", 3],
    ["Friend_2", 2],
  ]);
  expect(Object.keys(ask(aspen.uuid))).toEqual([
    "since",
    "rivals",
    "playsMost",
  ]);
});
