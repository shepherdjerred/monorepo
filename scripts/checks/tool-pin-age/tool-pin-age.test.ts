import { describe, expect, test } from "vitest";

import {
  ageViolations,
  parsePins,
  parseRecords,
  startingListGrowth,
  type PinRecord,
} from "./judge.ts";
import { releaseFrom, updateRecords } from "./update.ts";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const SECURITY_FIX = {
  kind: "critical-security-fix",
  advisory: "CVE-2026-12345",
  reason: "Remote code execution in the CI runner; every build is exposed.",
} as const;

function pin(overrides: Partial<PinRecord> = {}): PinRecord {
  return {
    version: "2.0.0",
    released: "2026-11-01T00:00:00.000Z",
    adopted: "2026-12-01T00:00:00.000Z",
    source: "https://example.test/releases/2.0.0",
    ...overrides,
  };
}

const young = { adopted: "2026-11-30T23:59:59.000Z" };

function onStartingList(oldEnoughOn: string): PinRecord {
  return pin({ ...young, exception: { kind: "starting-list", oldEnoughOn } });
}

function fileWithAdvisory(advisory: string): string {
  const exception = { ...SECURITY_FIX, advisory };
  return JSON.stringify({ tools: { jq: { ...pin(), exception } } });
}

const noLookup = () => Promise.reject(new Error("unexpected lookup"));

function violations(record: PinRecord): string[] {
  return ageViolations({ jq: "2.0.0" }, { jq: record }, NOW);
}

describe("ageViolations", () => {
  test("accepts a release adopted exactly 30 full days after publication", () => {
    expect(violations(pin())).toEqual([]);
  });

  test("rejects a release adopted one second early", () => {
    expect(violations(pin(young))).toEqual([
      expect.stringMatching(
        /^jq@2\.0\.0: .*under 30 days later\. Wait until 2026-12-01T00:00:00\.000Z/u,
      ),
    ]);
  });

  test("keeps rejecting an early adoption after the release has matured", () => {
    const later = new Date("2030-01-01T00:00:00.000Z");
    expect(ageViolations({ jq: "2.0.0" }, { jq: pin(young) }, later)).toEqual([
      expect.stringContaining("under 30 days later"),
    ]);
  });

  test("rejects a pin whose release date is not recorded", () => {
    const unknown = expect.stringContaining("release date unknown");
    expect(ageViolations({ jq: "2.0.0" }, {}, NOW)).toEqual([unknown]);
    expect(ageViolations({ jq: "2.0.1" }, { jq: pin() }, NOW)).toEqual([
      unknown,
    ]);
  });

  test("accepts an early adoption that names an advisory", () => {
    expect(violations(pin({ ...young, exception: SECURITY_FIX }))).toEqual([]);
  });

  test("rejects an exception that is no longer needed", () => {
    expect(violations(pin({ exception: SECURITY_FIX }))).toEqual([
      expect.stringContaining("remove its exception"),
    ]);
  });

  test("checks the date a starting-list entry turns 30 days old", () => {
    expect(violations(onStartingList("2026-12-01"))).toEqual([]);
    expect(violations(onStartingList("2026-12-02"))).toEqual([
      expect.stringContaining("must be 2026-12-01"),
    ]);
  });

  test("rejects an adoption date in the future", () => {
    expect(violations(pin({ adopted: "2026-12-25T00:00:00.000Z" }))).toEqual([
      "jq@2.0.0: its adoption date is in the future",
    ]);
  });

  test("rejects a record for a tool nothing pins", () => {
    expect(ageViolations({}, { jq: pin() }, NOW)).toEqual([
      expect.stringContaining("no longer pinned"),
    ]);
  });
});

test("the starting list only shrinks", () => {
  const listed = onStartingList("2026-12-01");
  expect(startingListGrowth({ jq: listed }, undefined)).toEqual([]);
  expect(startingListGrowth({ jq: listed }, { jq: listed })).toEqual([]);
  expect(startingListGrowth({ jq: pin() }, { jq: listed })).toEqual([]);
  expect(startingListGrowth({ jq: listed }, { jq: pin() })).toEqual([
    expect.stringContaining("can only shrink"),
  ]);
  expect(
    startingListGrowth({ jq: { ...listed, version: "2.0.1" } }, { jq: listed }),
  ).toHaveLength(1);
});

describe("parsing", () => {
  test("reads plain and table pins", () => {
    expect(
      parsePins({
        tools: { jq: "1.8.2", gen: { version: "2.1.0", os: ["macos"] } },
      }),
    ).toEqual({ jq: "1.8.2", gen: "2.1.0" });
  });

  test("rejects a security exception without a real advisory", () => {
    expect(
      parseRecords(fileWithAdvisory("GHSA-jfh8-c2jp-5v3q")),
    ).toHaveProperty("jq");
    expect(() => parseRecords(fileWithAdvisory("an important fix"))).toThrow(
      "name the advisory",
    );
  });
});

describe("releaseFrom", () => {
  const output = JSON.stringify([
    {
      version: "1.0.0",
      created_at: "2026-10-01T00:00:00Z",
      release_url: "https://example.test/1.0.0",
    },
    { version: "2.0.0", created_at: "2026-11-18T03:20:06.930042" },
    { version: "3.0.0" },
  ]);

  test("reads the date and where it came from", () => {
    expect(releaseFrom(output, "jq", "1.0.0")).toEqual({
      released: "2026-10-01T00:00:00.000Z",
      source: "https://example.test/1.0.0",
    });
  });

  test("reads a time without a zone as UTC", () => {
    expect(releaseFrom(output, "jq", "2.0.0")).toEqual({
      released: "2026-11-18T03:20:06.930Z",
      source: "mise ls-remote jq --json",
    });
  });

  test("reports no date for an undated or unlisted version", () => {
    expect(releaseFrom(output, "jq", "3.0.0")).toBeUndefined();
    expect(releaseFrom(output, "jq", "4.0.0")).toBeUndefined();
  });
});

describe("updateRecords", () => {
  const released = {
    released: "2026-12-20T00:00:00.000Z",
    source: "https://example.test/releases/2.0.1",
  };

  test("looks up only changed pins and drops their old exception", async () => {
    const kept = pin();
    const result = await updateRecords(
      { jq: "2.0.1", yq: "2.0.0" },
      {
        jq: pin({ ...young, exception: SECURITY_FIX }),
        yq: kept,
        gone: pin(),
      },
      NOW,
      (tool) => (tool === "jq" ? Promise.resolve(released) : noLookup()),
    );
    expect(result).toEqual({
      records: {
        jq: { version: "2.0.1", adopted: NOW.toISOString(), ...released },
        yq: kept,
      },
      unknown: [],
    });
  });

  test("leaves a pin with no published date unrecorded", async () => {
    const pins = { jq: "2.0.1" };
    const result = await updateRecords(pins, { jq: pin() }, NOW, () =>
      Promise.resolve(undefined),
    );
    expect(result).toEqual({ records: {}, unknown: ["jq@2.0.1"] });
    expect(ageViolations(pins, result.records, NOW)).toHaveLength(1);
  });

  test("accepts a young release again once it has turned 30 days old", async () => {
    const listed = pin({ ...young, exception: SECURITY_FIX });
    const pins = { jq: "2.0.0" };
    const early = new Date("2026-11-30T23:59:59.500Z");
    const before = await updateRecords(pins, { jq: listed }, early, noLookup);
    expect(before.records).toEqual({ jq: listed });
    const after = await updateRecords(pins, { jq: listed }, NOW, noLookup);
    expect(after.records).toEqual({ jq: pin({ adopted: NOW.toISOString() }) });
  });
});
