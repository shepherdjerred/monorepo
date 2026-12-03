import path from "node:path";
import { describe, expect, test } from "vitest";
import { patchChanges } from "@scout-for-lol/data/data-dragon/patch-changes.ts";
import type { RecentChange } from "@scout-for-lol/data/data-dragon/patch-changes-recent.ts";
import { ChampionIdSchema } from "@scout-for-lol/data/model/core/identifiers.ts";
import { openSnapshot } from "#src/lib/champion-meta/snapshot-v2-load.ts";
import {
  ageReference,
  buildItemIds,
  changeTrigger,
  recentChangesModel,
  RECENT_CHANGE_PATCHES,
} from "./recent-changes.ts";

const FIXTURE_INDEX = path.resolve(
  import.meta.dirname,
  "../../lib/champion-meta/__fixtures__/snapshot-v2/champion-meta/index.json",
);
const FACTS_ROOT = path.resolve(
  import.meta.dirname,
  "../../../../data/src/data-dragon/assets/facts",
);

async function fixtureSlice(slug: string, role: "MIDDLE" | "TOP") {
  const snapshot = await openSnapshot(FIXTURE_INDEX);
  const champion = await snapshot.champion(slug);
  const slice = champion.slices.find((entry) => entry.context.role === role);
  if (slice === undefined)
    throw new Error(`fixture ${slug} has a ${role} slice`);
  return { snapshot, champion, slice };
}

describe("buildItemIds", () => {
  test("lists each build path, then what follows the core, then the boots, once each", async () => {
    const { slice } = await fixtureSlice("ahri", "MIDDLE");
    const ids = buildItemIds(slice);
    const [mostPlayed] = slice.buildPaths.toSorted((a, b) => b.games - a.games);
    expect(ids.slice(0, mostPlayed?.itemIds.length)).toEqual(
      mostPlayed?.itemIds,
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of slice.itemsAfterCore ?? []) {
      expect(ids).toContain(entry.itemId);
    }
    for (const entry of slice.boots ?? []) expect(ids).toContain(entry.itemId);
  });
});

describe("ageReference", () => {
  test("is the snapshot's last day, so a rebuild writes the same page", async () => {
    const { snapshot } = await fixtureSlice("ahri", "MIDDLE");
    expect(ageReference(snapshot.index).toISOString()).toBe(
      "2026-11-20T00:00:00.000Z",
    );
  });

  test("a snapshot with no source has no reference", async () => {
    const { snapshot } = await fixtureSlice("ahri", "MIDDLE");
    expect(() => ageReference({ ...snapshot.index, source: null })).toThrow();
  });
});

describe("recentChangesModel", () => {
  test("a champion with changes gets its patches, newest first", async () => {
    const { snapshot, champion, slice } = await fixtureSlice(
      "syndra",
      "MIDDLE",
    );
    const model = recentChangesModel({
      championId: champion.id,
      slice,
      index: snapshot.index,
    });
    expect(model.patches.map((patch) => patch.patch)).toEqual([
      "26.23",
      "26.18",
    ]);
    expect(model.windowPatches).toBe(RECENT_CHANGE_PATCHES);
  });

  test("a champion the notes never touch gets none", async () => {
    const { snapshot, champion, slice } = await fixtureSlice("ahri", "MIDDLE");
    expect(
      recentChangesModel({
        championId: champion.id,
        slice,
        index: snapshot.index,
      }).patches,
    ).toEqual([]);
  });
});

const line = (overrides: Partial<RecentChange>): RecentChange => ({
  subject: { kind: "champion", id: ChampionIdSchema.parse(103), name: "Ahri" },
  ability: null,
  stat: "Cooldown",
  before: "14",
  after: "12",
  direction: "buff",
  ...overrides,
});

describe("changeTrigger", () => {
  test("an item row opens the item", () => {
    expect(
      changeTrigger(
        line({ subject: { kind: "item", id: 3118, name: "Malignance" } }),
        103,
      ),
    ).toEqual({ kind: "item", key: "3118", name: "Malignance" });
  });

  test("an ability row opens the champion's ability in that slot", () => {
    expect(
      changeTrigger(line({ ability: { slot: "E", name: "Charm" } }), 103),
    ).toEqual({ kind: "ability", key: "Ahri-E", name: "Charm" });
  });

  test("LeBlanc's recast opens her ultimate", () => {
    expect(
      changeTrigger(
        line({ ability: { slot: "RW", name: "Mimic: Distortion" } }),
        7,
      ),
    ).toEqual({ kind: "ability", key: "Leblanc-R", name: "Mimic: Distortion" });
  });

  test("base stats and slotless headings open nothing", () => {
    expect(changeTrigger(line({}), 103)).toBeUndefined();
    expect(
      changeTrigger(line({ ability: { slot: null, name: "Weapons" } }), 103),
    ).toBeUndefined();
  });

  test("every row in the committed notes names a game fact file that exists", async () => {
    const missing: string[] = [];
    for (const entry of patchChanges) {
      const championId =
        entry.subject.kind === "champion" ? entry.subject.id : 1;
      const trigger = changeTrigger(entry, championId);
      if (trigger === undefined) continue;
      const file = Bun.file(
        path.join(FACTS_ROOT, trigger.kind, `${trigger.key}.json`),
      );
      if (!(await file.exists())) {
        missing.push(`${trigger.kind}/${trigger.key}`);
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });
});
