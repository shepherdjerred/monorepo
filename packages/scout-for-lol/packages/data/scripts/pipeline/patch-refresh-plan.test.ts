import { expect, test } from "vitest";
import { PatchChangeLineSchema } from "#src/data-dragon/patch-changes-schema.ts";
import { ChampionTipsFileSchema } from "#src/tips/output/champion-tips.ts";
import {
  planPublishedTipRefresh,
  tipNotesBetweenVersions,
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

test("refreshes the general unit and just one unit for both matchup directions", () => {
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
  const files = new Map([
    ["Ahri", ahri],
    ["Syndra", syndra],
  ]);
  const note = PatchChangeLineSchema.parse({ ...RAW_NOTE, patch: "26.24" });

  expect(planPublishedTipRefresh(files, [])).toEqual({
    current: 3,
    candidates: [],
  });
  expect(planPublishedTipRefresh(files, [note])).toEqual({
    current: 1,
    candidates: [
      { lane: "middle", championIds: [103] },
      { lane: "middle", championIds: [103, 134] },
    ],
  });
});
