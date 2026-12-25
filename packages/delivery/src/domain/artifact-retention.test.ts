import { describe, expect, test } from "vitest";
import {
  RETENTION_REASONS,
  type EvaluateArtifactRetention,
  type RetentionObject,
} from "#shared/artifact-retention-contract.ts";
import {
  decideArtifactRetention,
  type ArchiveReference,
} from "./artifact-retention.ts";

const NOW = new Date("2026-12-24T00:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const digest = (n: number) => n.toString(16).padStart(64, "0");
const key = (n: number, site = "wiki") => `sites/${site}/${digest(n)}.tar`;

function object(
  n: number,
  overrides: Partial<RetentionObject> = {},
): RetentionObject {
  return {
    key: key(n),
    size: 100,
    lastModified: ago(30).toISOString(),
    ...overrides,
  };
}
function reference(
  n: number,
  overrides: Partial<ArchiveReference> = {},
): ArchiveReference {
  return {
    uri: `s3://delivery-artifacts/${key(n)}`,
    digests: [`sha256:${digest(n)}`],
    stores: ["delivery-artifacts"],
    registeredAt: ago(30),
    reasons: [],
    ...overrides,
  };
}
function decide(
  objects: RetentionObject[],
  references: ArchiveReference[],
  scope: "inventory" | "recheck" = "inventory",
) {
  const request: EvaluateArtifactRetention =
    scope === "inventory"
      ? { scope, listingStartedAt: NOW.toISOString(), objects }
      : { scope, objects };
  return decideArtifactRetention({
    request,
    references,
    evaluatedAt: NOW,
    rollbackWindowDays: 14,
  });
}

describe("decideArtifactRetention", () => {
  test("old unreferenced and unregistered objects are candidates, oldest first", () => {
    const result = decide(
      [object(1), object(2, { lastModified: ago(40).toISOString() })],
      [reference(1)],
    );
    expect(result.blocked).toEqual([]);
    expect(result.candidates.map((entry) => entry.key)).toEqual([
      key(2),
      key(1),
    ]);
    expect(result.totals).toEqual([
      {
        prefix: "sites/wiki",
        verdict: "candidate-unreferenced",
        objects: 1,
        bytes: 100,
      },
      {
        prefix: "sites/wiki",
        verdict: "candidate-unregistered",
        objects: 1,
        bytes: 100,
      },
    ]);
  });

  test.each(RETENTION_REASONS)("%s keeps an object of any age", (reason) => {
    const result = decide(
      [object(1, { lastModified: ago(900).toISOString() })],
      [reference(1, { reasons: [reason] })],
    );
    expect(result.blocked).toEqual([]);
    expect(result.candidates).toEqual([]);
    expect(result.totals).toMatchObject([{ verdict: reason, objects: 1 }]);
  });

  test("an object at or under the minimum age stays, registered or not", () => {
    const young = { lastModified: ago(14).toISOString() };
    const result = decide(
      [
        object(1, young),
        object(2, young),
        object(3, { lastModified: ago(-1).toISOString() }),
      ],
      [reference(1)],
    );
    expect(result.candidates).toEqual([]);
    expect(result.totals).toMatchObject([{ verdict: "too-young", objects: 3 }]);
  });

  test("a site stored plain and compressed is two objects, each judged on its own references", () => {
    const compressed = `${key(1)}.zst`;
    const result = decide(
      [object(1), object(1, { key: compressed })],
      [
        reference(1),
        reference(1, {
          uri: `s3://delivery-artifacts/${compressed}`,
          reasons: ["accepted"],
        }),
      ],
    );
    expect(result.blocked).toEqual([]);
    expect(result.candidates.map((entry) => entry.key)).toEqual([key(1)]);
  });

  test("a listing may mix both site formats, but one unknown name still stops every delete", () => {
    const known = [object(1), object(2, { key: `${key(2)}.zst` })];
    const mixed = decide(known, [reference(1)]);
    expect(mixed.blocked).toEqual([]);
    expect(mixed.candidates.map((entry) => entry.key)).toEqual([
      key(1),
      `${key(2)}.zst`,
    ]);
    const unknown = `${key(3)}.br`;
    const stopped = decide([...known, object(3, { key: unknown })], []);
    expect(stopped.blocked).toEqual([`Unknown object key (1): ${unknown}`]);
    expect(stopped.candidates).toEqual([]);
  });

  test.each([
    ["an unknown producer prefix", "backups/", ".tar"],
    ["an unknown suffix", "sites/wiki/", ".zip"],
    ["a site archive without its site", "sites/", ".tar"],
    ["a compressed site archive without its site", "sites/", ".tar.zst"],
    ["a compressed OpenTofu archive", "tofu/cloudflare/", ".tar.zst"],
    ["a compressed npm package", "npm/webring/", ".tar.zst"],
    ["a compressed upstream source", "sources/owner/repo/", ".tar.zst"],
    ["a compressed TRMNL plugin", "trmnl-plugins/weather/", ".tar.zst"],
  ])("%s makes nothing deletable", (_name, prefix, suffix) => {
    const result = decide(
      [object(1), object(2, { key: `${prefix}${digest(2)}${suffix}` })],
      [],
    );
    expect(result.blocked).toEqual([
      expect.stringContaining("Unknown object key (1)"),
    ]);
    expect(result.candidates).toEqual([]);
  });

  test.each<[string, ArchiveReference]>([
    [
      "Unparseable registered",
      reference(9, { uri: "s3://delivery-artifacts/x" }),
    ],
    [
      "Unparseable registered",
      reference(9, { uri: `https://seaweedfs/delivery-artifacts/${key(9)}` }),
    ],
    ["Registered digest", reference(1, { digests: [`sha256:${digest(8)}`] })],
    ["Registered store", reference(1, { stores: ["docker-hub"] })],
  ])("%s mismatch makes nothing deletable, on a recheck too", (kind, bad) => {
    for (const scope of ["inventory", "recheck"] as const) {
      const result = decide([object(1), object(2)], [bad], scope);
      expect(result.blocked).toEqual([expect.stringContaining(kind)]);
      expect(result.candidates).toEqual([]);
    }
  });

  test("an unread rollback window makes nothing deletable", () => {
    const result = decideArtifactRetention({
      request: { scope: "recheck", objects: [object(1)] },
      references: [],
      evaluatedAt: NOW,
      rollbackWindowDays: undefined,
    });
    expect(result).toMatchObject({
      rollbackWindowDays: null,
      blocked: [expect.stringContaining("delivery-rollback-window-days")],
      candidates: [],
    });
  });

  test("a listing that misses a referenced archive makes nothing deletable", () => {
    const missing = reference(2, { reasons: ["accepted"] });
    const result = decide([object(1)], [missing]);
    expect(result.blocked).toEqual([
      `Referenced archive is missing from the listing (1): ${key(2)}`,
    ]);
    expect(result.candidates).toEqual([]);
    // A recheck names a few objects, so it claims no completeness.
    expect(decide([object(1)], [missing], "recheck").candidates).toHaveLength(
      1,
    );
  });

  test("an unreferenced or just-registered archive may be absent", () => {
    const result = decide(
      [object(1)],
      [reference(2), reference(3, { registeredAt: NOW, reasons: ["recent"] })],
    );
    expect(result.blocked).toEqual([]);
    expect(result.candidates).toHaveLength(1);
  });

  test("a duplicated key makes nothing deletable and samples stay bounded", () => {
    const objects = Array.from({ length: 20 }, () => object(1));
    const result = decide(objects, []);
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0]).toMatch(/^Object listed twice \(19\)/u);
    expect(result.blocked[0]?.split(", ")).toHaveLength(5);
    expect(result.candidates).toEqual([]);
  });
});
