import { expect, test } from "vitest";
import { PatchChangeLineSchema } from "#src/data-dragon/patch-changes-schema.ts";
import { ChampionTipsFileSchema } from "#src/tips/output/champion-tips.ts";
import {
  planPublishedTipRefresh,
  tipNotesBetweenVersions,
  type PatchRefreshProgress,
} from "./patch-refresh-plan.ts";

const RAW_NOTE = {
  date: "2026-12-09",
  subject: { kind: "champion", id: 103, name: "Ahri" },
  ability: { name: "Orb of Deception", slot: "Q" },
  stat: "Damage",
  before: "40",
  after: "45",
  direction: "buff",
};

test("selects newer Riot notes across a season boundary, excluding same-patch changes", () => {
  const same = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "26.24" });
  const next = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "27.1" });
  const future = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "27.2" });

  expect(
    tipNotesBetweenVersions([same, next, future], "16.24.1", "17.1.1"),
  ).toEqual([next]);
  expect(
    tipNotesBetweenVersions([same, next, future], "16.24.1", "16.24.2"),
  ).toEqual([]);
});

function publishedCorpus() {
  const fields = {
    schemaVersion: 1,
    patch: "16.23.1",
    model: "claude-sonnet-5-5",
    promptVersion: "tips-4",
  };
  const set = { lane: "middle", inputHash: "0".repeat(64), tips: [] };
  const ahri = ChampionTipsFileSchema.parse({
    ...fields,
    champion: "Ahri",
    general: [{ ...set, combos: [] }],
    matchups: [{ ...set, opponent: "Syndra", comboRefs: [] }],
  });
  const syndra = ChampionTipsFileSchema.parse({
    ...fields,
    champion: "Syndra",
    general: [{ ...set, combos: [] }],
    matchups: [{ ...set, opponent: "Ahri", comboRefs: [] }],
  });
  return new Map([
    ["Ahri", ahri],
    ["Syndra", syndra],
  ]);
}

test("refreshes the general unit and just one unit for both matchup directions", () => {
  const note = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "26.24" });
  const input = {
    files: publishedCorpus(),
    fromDataDragon: "16.23.1",
    throughDataDragon: "16.24.1",
    progress: {},
  };

  expect(planPublishedTipRefresh({ ...input, notes: [] })).toEqual({
    current: 3,
    candidates: [],
  });
  expect(planPublishedTipRefresh({ ...input, notes: [note] })).toEqual({
    current: 1,
    candidates: [
      { key: "middle:103", lane: "middle", championIds: [103] },
      { key: "middle:103:134", lane: "middle", championIds: [103, 134] },
    ],
  });
});

test("continues an unfinished patch before buying another refresh for a completed unit", () => {
  const first = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "26.24" });
  const next = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "27.1" });
  const input = {
    files: publishedCorpus(),
    fromDataDragon: "16.23.1",
    throughDataDragon: "17.1.1",
    progress: {
      "middle:103": { patch: "16.24.1", inputHash: "0".repeat(64) },
    } satisfies PatchRefreshProgress,
  };

  expect(
    planPublishedTipRefresh({ ...input, notes: [first] }).candidates,
  ).toEqual([
    { key: "middle:103:134", lane: "middle", championIds: [103, 134] },
  ]);
  expect(
    planPublishedTipRefresh({ ...input, notes: [first, next] }).candidates,
  ).toEqual([
    { key: "middle:103:134", lane: "middle", championIds: [103, 134] },
    { key: "middle:103", lane: "middle", championIds: [103] },
  ]);
});

test("ignores stale progress if either side of the published matchup changed", () => {
  const note = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "26.24" });
  const files = publishedCorpus();
  const input = {
    files,
    notes: [note],
    fromDataDragon: "16.23.1",
    throughDataDragon: "16.24.1",
    progress: {
      "middle:103:134": { patch: "16.24.1", inputHash: "0".repeat(64) },
    } satisfies PatchRefreshProgress,
  };

  expect(
    planPublishedTipRefresh(input).candidates.map(({ key }) => key),
  ).toEqual(["middle:103"]);
  const changed = files.get("Syndra");
  if (changed === undefined) throw new Error("Missing test fixture");
  files.set("Syndra", {
    ...changed,
    matchups: changed.matchups.map((set) => ({
      ...set,
      inputHash: "1".repeat(64),
    })),
  });
  expect(
    planPublishedTipRefresh(input).candidates.map(({ key }) => key),
  ).toEqual(["middle:103", "middle:103:134"]);
});
