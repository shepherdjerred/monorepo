import { describe, expect, test } from "vitest";
import {
  compareInstalls,
  type InstallSnapshot,
  storeEntryId,
} from "./install-drift.ts";

type Entries = Record<string, Record<string, string>>;

function install(
  entries: Entries,
  roots: Record<string, Record<string, string>>,
): InstallSnapshot {
  return {
    entries: new Map(
      Object.entries(entries).map(([entry, links]) => [
        entry,
        { id: storeEntryId(entry), links: new Map(Object.entries(links)) },
      ]),
    ),
    roots: new Map(
      Object.entries(roots).map(([dir, links]) => [
        dir,
        new Map(Object.entries(links)),
      ]),
    ),
  };
}

// debug's supports-color is an optional peer the full lockfile links.
const full = install(
  {
    "debug@4.4.3+0000000000000001": {
      ms: "ms@2.1.3",
      "supports-color": "supports-color@8.1.1",
    },
    "ms@2.1.3": {},
    "supports-color@8.1.1": {},
  },
  { "packages/app": { debug: "debug@4.4.3+0000000000000001" } },
);

describe("storeEntryId", () => {
  test("reads the package id out of an isolated store entry", () => {
    expect(storeEntryId("@scope+tool@1.0.0+0123456789abcdef")).toBe(
      "@scope/tool@1.0.0",
    );
    expect(storeEntryId("ms@2.1.3")).toBe("ms@2.1.3");
    expect(() => storeEntryId("node_modules")).toThrow(
      "not an isolated store entry",
    );
  });
});

describe("compareInstalls", () => {
  test("passes an identical install, whatever its peer hashes", () => {
    const projected = install(
      {
        "debug@4.4.3+0000000000000002": {
          ms: "ms@2.1.3",
          "supports-color": "supports-color@8.1.1",
        },
        "ms@2.1.3": {},
        "supports-color@8.1.1": {},
      },
      { "packages/app": { debug: "debug@4.4.3+0000000000000002" } },
    );
    expect(compareInstalls(full, projected)).toEqual({
      removed: [],
      added: [],
      violations: [],
    });
  });

  test("fails a dropped optional peer", () => {
    const projected = install(
      { "debug@4.4.3": { ms: "ms@2.1.3" }, "ms@2.1.3": {} },
      { "packages/app": { debug: "debug@4.4.3" } },
    );
    const report = compareInstalls(full, projected);
    expect(report.removed).toEqual(["supports-color@8.1.1"]);
    expect(report.violations).toEqual([
      "supports-color@8.1.1 is installed only by the full lockfile",
      "debug@4.4.3 links supports-color to nothing (full lockfile: supports-color@8.1.1)",
    ]);
  });

  test("fails an optional peer bound to a different version", () => {
    const projected = install(
      {
        "debug@4.4.3": {
          ms: "ms@2.1.3",
          "supports-color": "supports-color@7.2.0",
        },
        "ms@2.1.3": {},
        "supports-color@7.2.0": {},
      },
      { "packages/app": { debug: "debug@4.4.3" } },
    );
    expect(compareInstalls(full, projected).violations).toEqual([
      "supports-color@8.1.1 is installed only by the full lockfile",
      "supports-color@7.2.0 is installed only by the projection",
      "debug@4.4.3 links supports-color to supports-color@7.2.0 (full lockfile: supports-color@8.1.1)",
    ]);
  });

  test("fails a workspace link bound to a different package", () => {
    const projected = install(
      {
        "debug@4.4.3": {
          ms: "ms@2.1.3",
          "supports-color": "supports-color@8.1.1",
        },
        "ms@2.1.3": {},
        "supports-color@8.1.1": {},
      },
      { "packages/app": { debug: "debug@4.4.3", ms: "ms@2.1.3" } },
    );
    expect(compareInstalls(full, projected).violations).toEqual([
      "packages/app links ms to ms@2.1.3 (full lockfile: nothing)",
    ]);
  });
});
