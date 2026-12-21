import { describe, expect, test } from "vitest";
import {
  PATCH_CHANGES_ASSET,
  generatePatchChangesJson,
} from "./generate-patch-changes.ts";
import { PATCH_NOTES_ARCHIVE_DIR } from "./patch-notes-archive.ts";
import {
  getPatchChanges,
  patchChanges,
} from "#src/data-dragon/patch-changes.ts";

const HISTORICAL_BASELINE = [
  "26.23",
  "26.22",
  "26.21",
  "26.20",
  "26.19",
  "26.18",
  "26.17",
  "26.16",
  "26.15",
  "26.14",
] as const;

function parsePatchOrder(patch: string): readonly [number, number] {
  const match = /^(\d+)\.(\d+)$/.exec(patch);
  if (match === null) {
    throw new Error(`Unexpected patch filename stem: ${patch}`);
  }
  return [Number(match[1]), Number(match[2])];
}

function comparePatchesDescending(left: string, right: string): number {
  const [leftMajor, leftMinor] = parsePatchOrder(left);
  const [rightMajor, rightMinor] = parsePatchOrder(right);
  return rightMajor - leftMajor || rightMinor - leftMinor;
}

describe("patch-changes.generated.json", () => {
  test("is exactly what the archive generates", async () => {
    expect(await Bun.file(PATCH_CHANGES_ASSET).text()).toBe(
      await generatePatchChangesJson(),
    );
  });

  test("lists the newest patch first and keeps every archived patch", () => {
    const patches = [...new Set(patchChanges.map((line) => line.patch))];
    const archived = [
      ...new Bun.Glob("*.html").scanSync({ cwd: PATCH_NOTES_ARCHIVE_DIR }),
    ]
      .map((name) => name.replace(/\.html$/, ""))
      .toSorted(comparePatchesDescending);
    expect(patches).toEqual(archived);
    for (const patch of HISTORICAL_BASELINE) {
      expect(patches).toContain(patch);
    }
  });

  test("looks up one champion across patches", () => {
    const aatrox = getPatchChanges("champion", 266);
    expect(aatrox.length).toBeGreaterThan(0);
    expect(aatrox.every((line) => line.subject.name === "Aatrox")).toBe(true);
    expect(aatrox.some((line) => line.patch === "26.19")).toBe(true);
  });
});
