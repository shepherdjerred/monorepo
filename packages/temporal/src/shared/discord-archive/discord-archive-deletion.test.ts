import { describe, expect, test } from "vitest";
import { z } from "zod/v4";
import {
  CorpusObservationSchema,
  CurrentMessageSchema,
  type CorpusObservation,
  type CurrentMessage,
} from "./discord-archive-schemas.ts";
import {
  markDeletedMessages,
  overlapProvenContiguousFrom,
} from "./discord-archive-deletion.ts";
import {
  mergeCurrentProjection,
  parseProjectionNdjson,
  projectionChecksum,
  serializeProjection,
  sha256,
} from "./discord-archive-projection.ts";

const FIRST_SNAPSHOT = "00000000-0000-4000-8000-000000000001";
const SECOND_SNAPSHOT = "00000000-0000-4000-8000-000000000002";
const FIRST_DETECTED_AT = "2026-12-01T00:00:00.000Z";
const SECOND_DETECTED_AT = "2026-12-02T00:00:00.000Z";

function observation(
  messageId: string,
  source: "seed" | "discord-rest" = "discord-rest",
): CorpusObservation {
  return CorpusObservationSchema.parse({
    schemaVersion: 1,
    source,
    sourceKey: `${source}/${messageId}`,
    observedAt: "2026-11-01T00:00:00.000Z",
    guildId: "123",
    guildSlug: "glitter-boys",
    channelId: "456",
    messageId,
    author: {
      id: "111",
      username: "person",
      globalName: "Person",
      discriminator: "0",
      bot: false,
      avatar: null,
    },
    content: `message ${messageId}`,
    timestamp: "2026-10-01T00:00:00.000Z",
    editedTimestamp: null,
    type: 0,
    flags: "0",
    pinned: false,
    tts: false,
    attachments: [],
    referencedMessageId: null,
    raw: { id: messageId },
  });
}

function baseline(...messageIds: string[]): CurrentMessage[] {
  return mergeCurrentProjection(
    [],
    messageIds.map((messageId) => observation(messageId)),
  );
}

function detect(
  projection: readonly CurrentMessage[],
  input: {
    observed: string[];
    from: string | null;
    detectedAt?: string;
    snapshotId?: string;
  },
) {
  return markDeletedMessages(projection, {
    observedMessageIds: new Set(input.observed),
    provenContiguousFrom: input.from,
    detectedAt: input.detectedAt ?? FIRST_DETECTED_AT,
    detectedInSnapshotId: input.snapshotId ?? FIRST_SNAPSHOT,
  });
}

function deletedIds(projection: readonly CurrentMessage[]): string[] {
  return projection
    .filter((message) => message.deletion !== null)
    .map((message) => message.messageId);
}

describe("Discord archive deletion detection", () => {
  test("overlap marks unobserved messages above the proven bound only", () => {
    const result = detect(baseline("10", "20", "30", "40", "50"), {
      observed: ["30", "50"],
      from: overlapProvenContiguousFrom({
        stoppedBecause: "cutoff-reached",
        oldestObservedMessageId: "30",
        channelId: "456",
      }),
    });

    expect(deletedIds(result.projection)).toEqual(["40"]);
    expect(result.newlyDeletedCount).toBe(1);
    expect(
      result.projection.find((m) => m.messageId === "40")?.deletion,
    ).toEqual({
      detectedAt: FIRST_DETECTED_AT,
      detectedInSnapshotId: FIRST_SNAPSHOT,
    });
  });

  test("nothing at or below the proven bound is deleted", () => {
    const result = detect(baseline("10", "20", "30"), {
      observed: ["30"],
      from: "30",
    });

    expect(deletedIds(result.projection)).toEqual([]);
    expect(result.newlyDeletedCount).toBe(0);
  });

  test("compares snowflakes numerically, not lexically", () => {
    const result = detect(baseline("9", "100"), { observed: [], from: "50" });

    expect(deletedIds(result.projection)).toEqual(["100"]);
  });

  test("an empty channel proves every stored message deleted", () => {
    const result = detect(baseline("10", "20", "30"), {
      observed: [],
      from: overlapProvenContiguousFrom({
        stoppedBecause: "empty-channel",
        oldestObservedMessageId: null,
        channelId: "456",
      }),
    });

    expect(deletedIds(result.projection)).toEqual(["10", "20", "30"]);
    expect(result.newlyDeletedCount).toBe(3);
  });

  test("a full refresh marks every stored message the traversal missed", () => {
    const merged = mergeCurrentProjection(baseline("10", "20", "30"), [
      observation("20"),
      observation("40"),
    ]);
    const result = detect(merged, { observed: ["20", "40"], from: null });

    expect(deletedIds(result.projection)).toEqual(["10", "30"]);
    expect(result.projection.map((message) => message.messageId)).toEqual([
      "10",
      "20",
      "30",
      "40",
    ]);
  });

  test("a cutoff-reached overlap without observations is a broken contract", () => {
    expect(() =>
      overlapProvenContiguousFrom({
        stoppedBecause: "cutoff-reached",
        oldestObservedMessageId: null,
        channelId: "456",
      }),
    ).toThrow("observed no messages");
  });
});

describe("Discord archive sticky tombstones", () => {
  const tombstoned = detect(baseline("10", "20"), {
    observed: ["10"],
    from: null,
  }).projection;

  test("a later detection keeps the original detectedAt and snapshot", () => {
    const again = detect(tombstoned, {
      observed: ["10"],
      from: null,
      detectedAt: SECOND_DETECTED_AT,
      snapshotId: SECOND_SNAPSHOT,
    });

    expect(again.newlyDeletedCount).toBe(0);
    expect(again.projection).toEqual(tombstoned);
  });

  test("a merge that sees the baseline row again keeps the tombstone", () => {
    const merged = mergeCurrentProjection(tombstoned, [
      observation("10"),
      observation("20", "seed"),
    ]);

    expect(
      merged.find((message) => message.messageId === "20")?.deletion,
    ).toEqual({
      detectedAt: FIRST_DETECTED_AT,
      detectedInSnapshotId: FIRST_SNAPSHOT,
    });
    expect(deletedIds(merged)).toEqual(["20"]);
  });

  test("Discord returning a tombstoned message again fails loudly", () => {
    expect(() =>
      mergeCurrentProjection(tombstoned, [observation("20")]),
    ).toThrow(`marked deleted in ${FIRST_SNAPSHOT} but Discord returned it`);
  });
});

describe("Discord archive projection schema versions", () => {
  const rows = baseline("10", "20");
  const v1Ndjson = serializeProjection(rows, 1);

  test("v1 rows carry no deletion key and keep their stored checksum", () => {
    const first = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(v1Ndjson.split("\n")[0] ?? ""));

    expect(first["schemaVersion"]).toBe(1);
    expect("deletion" in first).toBe(false);
    expect(projectionChecksum(rows, 1)).toBe(sha256(v1Ndjson));
    expect(projectionChecksum(rows, 1)).not.toBe(projectionChecksum(rows, 2));
  });

  test("reading v1 rows maps them to deletion null", () => {
    const parsed = parseProjectionNdjson(new TextEncoder().encode(v1Ndjson), 1);

    expect(parsed).toEqual(rows);
    expect(parsed.every((message) => message.deletion === null)).toBe(true);
    expect(parsed.every((message) => message.schemaVersion === 2)).toBe(true);
    expect(serializeProjection(parsed, 1)).toBe(v1Ndjson);
  });

  test("v2 rows round-trip tombstones", () => {
    const withTombstone = detect(rows, {
      observed: ["10"],
      from: null,
    }).projection;
    const ndjson = serializeProjection(withTombstone, 2);

    expect(parseProjectionNdjson(new TextEncoder().encode(ndjson), 2)).toEqual(
      withTombstone,
    );
  });

  test("a row version that differs from the manifest version is rejected", () => {
    expect(() =>
      parseProjectionNdjson(new TextEncoder().encode(v1Ndjson), 2),
    ).toThrow("schema version 1, expected 2");
    expect(() =>
      parseProjectionNdjson(
        new TextEncoder().encode(serializeProjection(rows, 2)),
        1,
      ),
    ).toThrow("schema version 2, expected 1");
  });

  test("an unknown row version is rejected", () => {
    expect(() =>
      CurrentMessageSchema.parse({ ...rows[0], schemaVersion: 3 }),
    ).toThrow();
  });

  test("a tombstoned message cannot be written as a v1 row", () => {
    const withTombstone = detect(rows, {
      observed: ["10"],
      from: null,
    }).projection;

    expect(() => serializeProjection(withTombstone, 1)).toThrow(
      "cannot be written to a v1 projection",
    );
  });
});
