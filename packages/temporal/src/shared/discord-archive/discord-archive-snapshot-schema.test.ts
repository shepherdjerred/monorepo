import { describe, expect, test } from "vitest";
import { GuildSnapshotSchema } from "./discord-archive-schemas.ts";

const UUID = "00000000-0000-4000-8000-000000000000";
const SHA256 = "0".repeat(64);
const TIMESTAMP = "2026-12-16T00:00:00.000Z";

function stored(key: string) {
  return {
    key,
    sha256: SHA256,
    receipt: {
      store: "seaweedfs",
      bucket: "archive",
      key,
      sha256: SHA256,
      etag: "etag",
      writtenAt: TIMESTAMP,
    },
  };
}

function snapshot() {
  return {
    snapshotId: UUID,
    guildId: "1",
    createdAt: TIMESTAMP,
    inventoryObject: stored("inventory.json"),
    channelManifestObjects: [stored("state.json")],
    expectedChannelIds: ["2"],
    completeChannelIds: ["2"],
    uniqueMessageCount: 3,
    complete: true,
  };
}

describe("Guild snapshot versions", () => {
  test("a stored version 1 snapshot still parses and reads as having no structure", () => {
    const parsed = GuildSnapshotSchema.parse({
      schemaVersion: 1,
      ...snapshot(),
    });
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.structureObject).toBeNull();
  });

  test("version 2 names its structure manifest", () => {
    const structureObject = stored("structure/manifest.json");
    const parsed = GuildSnapshotSchema.parse({
      schemaVersion: 2,
      ...snapshot(),
      structureObject,
    });
    expect(parsed.structureObject).toEqual(structureObject);
  });

  test("a version 2 snapshot cannot omit or null its structure object", () => {
    expect(
      GuildSnapshotSchema.safeParse({ schemaVersion: 2, ...snapshot() })
        .success,
    ).toBe(false);
    expect(
      GuildSnapshotSchema.safeParse({
        schemaVersion: 2,
        ...snapshot(),
        structureObject: null,
      }).success,
    ).toBe(false);
  });

  test("a version 1 snapshot cannot smuggle in a structure object", () => {
    expect(
      GuildSnapshotSchema.safeParse({
        schemaVersion: 1,
        ...snapshot(),
        structureObject: stored("structure/manifest.json"),
      }).success,
    ).toBe(false);
  });

  test("channel completeness is enforced in both versions", () => {
    const broken = { ...snapshot(), completeChannelIds: [] };
    expect(
      GuildSnapshotSchema.safeParse({ schemaVersion: 1, ...broken }).success,
    ).toBe(false);
    expect(
      GuildSnapshotSchema.safeParse({
        schemaVersion: 2,
        ...broken,
        structureObject: stored("structure/manifest.json"),
      }).success,
    ).toBe(false);
  });
});
