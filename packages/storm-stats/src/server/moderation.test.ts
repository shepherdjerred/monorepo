import { expect, test } from "vitest";
import { StaffModerationResponseSchema } from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { basePlayerSnapshot, openSeededTestApps } from "./test-harness.ts";
import type { StormStatsStore } from "./store.ts";

function ingestEvidenceFixture(
  store: StormStatsStore,
  now: string,
  uuid: string,
  events: Parameters<StormStatsStore["ingestBatch"]>[0]["events"],
): void {
  store.ingestBatch({
    schemaVersion: 3,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: now,
    events,
    playerSnapshots: [
      { ...basePlayerSnapshot(uuid, now), playerName: "TestPlayer" },
    ],
    serverSnapshot: null,
    domainSnapshots: null,
  });
}

function staffEvidenceFixture(now: string, uuid: string) {
  const evidence = {
    type: "staff_evidence" as const,
    sourceSequence: 1,
    eventId: "00000000-0000-4000-8000-000000000102",
    occurredAt: now,
    playerUuid: uuid,
    playerName: "TestPlayer",
    source: "grim" as const,
    surface: "grim",
    audience: "staff",
    text: "Example evidence",
    outcome: "flagged",
    details: "Example details",
    objectRef: "example",
  };
  return {
    evidence,
    batch: {
      schemaVersion: 3 as const,
      batchId: "00000000-0000-4000-8000-000000000101",
      serverName: "The Storm",
      sentAt: now,
      events: [evidence],
      playerSnapshots: [
        { ...basePlayerSnapshot(uuid, now), playerName: "TestPlayer" },
      ],
      serverSnapshot: null,
      domainSnapshots: null,
    },
  };
}

test("current standing expires and resets cannot be undone by delayed snapshots", () => {
  const now = new Date();
  const timestamp = now.toISOString();
  const uuid = "00000000-0000-4000-8000-000000000123";
  const other = "00000000-0000-4000-8000-000000000124";
  const { store } = openSeededTestApps(now);
  const snapshot = {
    type: "staff_standing" as const,
    eventId: crypto.randomUUID(),
    occurredAt: timestamp,
    playerUuid: uuid,
    sourceSequence: 1,
    banned: true,
    banExpiresAt: new Date(now.getTime() - 60_000).toISOString(),
    muted: null,
    muteExpiresAt: null,
  };
  try {
    ingestEvidenceFixture(store, timestamp, uuid, [snapshot]);
    expect(store.getModeration(uuid)?.standing).toEqual({
      banned: false,
      muted: null,
      capturedAt: timestamp,
    });
    ingestEvidenceFixture(store, timestamp, other, [
      {
        type: "staff_standing_reset",
        eventId: crypto.randomUUID(),
        occurredAt: timestamp,
        playerUuid: other,
        sourceSequence: 1,
      },
    ]);
    ingestEvidenceFixture(store, timestamp, uuid, [
      { ...snapshot, eventId: crypto.randomUUID() },
    ]);
    expect(store.getModeration(uuid)?.standing).toEqual({
      banned: null,
      muted: null,
      capturedAt: null,
    });
    ingestEvidenceFixture(store, timestamp, uuid, [
      {
        ...snapshot,
        eventId: crypto.randomUUID(),
        sourceSequence: 2,
        banned: true,
        banExpiresAt: null,
        muted: false,
      },
    ]);
    ingestEvidenceFixture(store, timestamp, uuid, [
      { ...snapshot, eventId: crypto.randomUUID(), sourceSequence: 1 },
    ]);
    expect(store.getModeration(uuid)?.standing).toEqual({
      banned: true,
      muted: false,
      capturedAt: timestamp,
    });
    const stale = new Date(now.getTime() - 31 * 60_000).toISOString();
    ingestEvidenceFixture(store, timestamp, uuid, [
      {
        ...snapshot,
        eventId: crypto.randomUUID(),
        sourceSequence: 3,
        occurredAt: stale,
      },
    ]);
    expect(store.getModeration(uuid)?.standing).toEqual({
      banned: null,
      muted: null,
      capturedAt: stale,
    });
  } finally {
    store.close();
  }
});

test("staff evidence is idempotent, ordered and unavailable on the public API", async () => {
  const now = "2026-11-22T20:00:00.000Z";
  const uuid = "00000000-0000-4000-8000-000000000123";
  const { store, publicApp, staffApp } = openSeededTestApps(new Date(now));
  try {
    const { evidence, batch } = staffEvidenceFixture(now, uuid);
    expect(store.ingestBatch(batch).acceptedEvents).toBe(1);
    expect(store.ingestBatch(batch).duplicateEvents).toBe(1);
    const response = await staffApp.request(
      `/api/staff/players/${uuid}/moderation`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = StaffModerationResponseSchema.parse(await response.json());
    expect(body.records).toHaveLength(1);
    expect(body.records[0]?.event.type).toBe("staff_evidence");
    const publicPlayer = await publicApp.request(
      `/api/staff/players/${uuid}/moderation`,
    );
    const publicOverview = await publicApp.request("/api/staff/moderation");
    expect(publicPlayer.status).toBe(404);
    expect(publicOverview.status).toBe(404);
    const reset = {
      type: "staff_safety_reset" as const,
      sourceSequence: 1,
      eventId: "00000000-0000-4000-8000-000000000103",
      occurredAt: "2026-11-22T20:01:00.000Z",
      playerUuid: uuid,
    };
    store.ingestBatch({ ...batch, events: [reset] });
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...evidence,
          eventId: "00000000-0000-4000-8000-000000000104",
          occurredAt: "2026-11-22T20:02:00.000Z",
        },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(0);
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...evidence,
          sourceSequence: 2,
          eventId: "00000000-0000-4000-8000-000000000105",
        },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(1);
    const sampleAt = new Date(Date.now() - 60_000).toISOString();
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_mining",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000106",
          occurredAt: sampleAt,
          playerUuid: uuid,
          playerName: "TestPlayer",
          world: "world",
          windowStart: sampleAt,
          diamondOre: 2,
          otherBlocks: 50,
          activeMs: 60_000,
          placedOreExcluded: 1,
        },
      ],
    });
    expect(store.getModeration(uuid)?.mining).toEqual({
      diamondOre: 2,
      otherBlocks: 50,
      activeMs: 60_000,
      placedOreExcluded: 1,
      samples: 1,
    });
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_mining_reset",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000117",
          occurredAt: sampleAt,
          playerUuid: uuid,
        },
      ],
    });
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_mining",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000118",
          occurredAt: sampleAt,
          playerUuid: uuid,
          playerName: "TestPlayer",
          world: "world",
          windowStart: sampleAt,
          diamondOre: 2,
          otherBlocks: 50,
          activeMs: 60_000,
          placedOreExcluded: 1,
        },
      ],
    });
    expect(store.getModeration(uuid)?.mining?.samples).toBe(0);
  } finally {
    store.close();
  }
});

test("chunked evidence and moderation respect source-specific resets", () => {
  const now = "2026-11-22T20:00:00.000Z";
  const uuid = "00000000-0000-4000-8000-000000000123";
  const { store } = openSeededTestApps(new Date(now));
  const { evidence, batch } = staffEvidenceFixture(now, uuid);
  const sampleAt = new Date(Date.now() - 60_000).toISOString();
  try {
    store.ingestBatch({
      ...batch,
      events: [{ ...evidence, sourceSequence: 2 }],
    });
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_moderation",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000107",
          occurredAt: sampleAt,
          playerUuid: uuid,
          action: "mute",
          actorName: "Mod",
          actorUuid: null,
          source: "chat",
          reason: "Example",
          expiresAt: null,
        },
      ],
    });
    expect(store.getModeration(uuid)?.standing).toEqual({
      banned: null,
      muted: null,
      capturedAt: null,
    });
    const largeEvidence = {
      ...evidence,
      sourceSequence: 3,
      eventId: "00000000-0000-4000-8000-000000000108",
      occurredAt: sampleAt,
      text: "Large 🐱 record",
    };
    const bytes = Buffer.from(JSON.stringify(largeEvidence));
    const middle = bytes.indexOf(Buffer.from("🐱")) + 2;
    const chunk = {
      type: "staff_evidence_chunk" as const,
      sourceSequence: 3,
      occurredAt: sampleAt,
      evidenceId: largeEvidence.eventId,
      playerUuid: uuid,
      chunkCount: 2,
    };
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...chunk,
          eventId: "00000000-0000-4000-8000-000000000109",
          chunkIndex: 1,
          data: bytes.subarray(middle).toString("base64"),
        },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(2);
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...chunk,
          eventId: "00000000-0000-4000-8000-000000000110",
          chunkIndex: 0,
          data: bytes.subarray(0, middle).toString("base64"),
        },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(3);
    const firstChunk = store.getEvidenceChunk(largeEvidence.eventId, 0);
    const secondChunk = store.getEvidenceChunk(largeEvidence.eventId, 1);
    expect((firstChunk?.text ?? "") + (secondChunk?.text ?? "")).toBe(
      bytes.toString(),
    );
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_safety_reset",
          sourceSequence: 3,
          eventId: "00000000-0000-4000-8000-000000000111",
          occurredAt: sampleAt,
          playerUuid: uuid,
        },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(1);
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_moderation_reset",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000113",
          occurredAt: sampleAt,
          playerUuid: uuid,
          source: "chat",
        },
      ],
    });
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_moderation",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000112",
          occurredAt: sampleAt,
          playerUuid: uuid,
          action: "mute",
          actorName: "Mod",
          actorUuid: null,
          source: "chat",
          reason: "Old",
          expiresAt: null,
        },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(0);
    expect(store.getEvidenceChunk(largeEvidence.eventId, 0)).toBeNull();
    const actorUuid = "00000000-0000-4000-8000-000000000124";
    const moderation = {
      type: "staff_moderation" as const,
      sourceSequence: 1,
      eventId: "00000000-0000-4000-8000-000000000114",
      occurredAt: sampleAt,
      playerUuid: uuid,
      action: "ban",
      actorName: "Mod",
      actorUuid,
      source: "essentials" as const,
      reason: "Example",
      expiresAt: null,
    };
    store.ingestBatch({ ...batch, events: [moderation] });
    expect(store.getModeration(uuid)?.records).toHaveLength(1);
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_moderation_reset",
          sourceSequence: 1,
          eventId: "00000000-0000-4000-8000-000000000115",
          occurredAt: sampleAt,
          playerUuid: actorUuid,
          source: "essentials",
        },
      ],
    });
    store.ingestBatch({
      ...batch,
      events: [
        { ...moderation, eventId: "00000000-0000-4000-8000-000000000116" },
      ],
    });
    expect(store.getModeration(uuid)?.records).toHaveLength(0);
  } finally {
    store.close();
  }
});

test("large ordinary records have bounded summaries and lossless paginated details", async () => {
  const now = "2026-11-22T20:00:00.000Z";
  const uuid = "00000000-0000-4000-8000-000000000123";
  const { store, staffApp } = openSeededTestApps(new Date(now));
  try {
    const events = Array.from({ length: 8 }, () => ({
      type: "staff_evidence" as const,
      sourceSequence: 1,
      eventId: crypto.randomUUID(),
      occurredAt: now,
      playerUuid: uuid,
      playerName: "TestPlayer",
      source: "safety" as const,
      surface: "chat",
      audience: "staff",
      text: "word 🐱 ".repeat(40_000),
      outcome: "recorded",
      details: "details",
      objectRef: "sample",
    }));
    ingestEvidenceFixture(store, now, uuid, events);
    const response = await staffApp.request(
      `/api/staff/players/${uuid}/moderation`,
    );
    const raw = await response.text();
    expect(Buffer.byteLength(raw)).toBeLessThan(2_097_152);
    const body = StaffModerationResponseSchema.parse(
      JSON.parse(raw) as unknown,
    );
    expect(body.records).toHaveLength(8);
    const first = events[0];
    if (first === undefined) throw new Error("missing fixture");
    const parts: string[] = [];
    for (let index = 0; ; index += 1) {
      const part = store.getEvidenceChunk(first.eventId, index);
      if (part === null) break;
      parts.push(part.text);
    }
    expect(JSON.parse(parts.join(""))).toEqual(first);
  } finally {
    store.close();
  }
});

test("even a full page of escape-heavy summaries fits the forum proxy", async () => {
  const now = "2026-11-22T20:00:00.000Z";
  const uuid = "00000000-0000-4000-8000-000000000123";
  const { store, staffApp } = openSeededTestApps(new Date(now));
  try {
    const raw = "\u0001".repeat(1000);
    const events = Array.from({ length: 200 }, () => ({
      type: "staff_evidence" as const,
      sourceSequence: 1,
      eventId: crypto.randomUUID(),
      occurredAt: now,
      playerUuid: uuid,
      playerName: "TestPlayer",
      source: "safety" as const,
      surface: raw,
      audience: raw,
      text: raw,
      outcome: raw,
      details: raw,
      objectRef: raw,
    }));
    ingestEvidenceFixture(store, now, uuid, events);
    const response = await staffApp.request(
      `/api/staff/players/${uuid}/moderation`,
    );
    const body = await response.text();
    expect(Buffer.byteLength(body)).toBeLessThan(2_097_152);
    expect(
      StaffModerationResponseSchema.parse(JSON.parse(body) as unknown).records,
    ).toHaveLength(200);
  } finally {
    store.close();
  }
});

test("reset watermarks use source order rather than timestamps, including incomplete chunks", () => {
  const uuid = "00000000-0000-4000-8000-000000000123";
  const actor = "00000000-0000-4000-8000-000000000124";
  const early = "2026-01-01T00:00:00.000Z";
  const late = "2026-12-01T00:00:00.000Z";
  const { store } = openSeededTestApps(new Date(late));
  const batch = {
    schemaVersion: 3 as const,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: late,
    playerSnapshots: [
      { ...basePlayerSnapshot(uuid, late), playerName: "TestPlayer" },
    ],
    serverSnapshot: null,
    domainSnapshots: null,
  };
  const ingest = (events: Parameters<typeof store.ingestBatch>[0]["events"]) =>
    store.ingestBatch({ ...batch, events });
  const evidence = {
    type: "staff_evidence" as const,
    sourceSequence: 10,
    eventId: crypto.randomUUID(),
    occurredAt: late,
    playerUuid: uuid,
    playerName: "TestPlayer",
    source: "safety" as const,
    surface: "chat",
    audience: "staff",
    text: "deleted",
    outcome: "recorded",
    details: "",
    objectRef: "",
  };
  const chunk = {
    type: "staff_evidence_chunk" as const,
    sourceSequence: 11,
    eventId: crypto.randomUUID(),
    occurredAt: late,
    evidenceId: crypto.randomUUID(),
    playerUuid: uuid,
    chunkIndex: 0,
    chunkCount: 2,
    data: "YQ==",
  };
  const moderation = {
    type: "staff_moderation" as const,
    sourceSequence: 20,
    eventId: crypto.randomUUID(),
    occurredAt: late,
    playerUuid: uuid,
    source: "essentials" as const,
    action: "ban",
    actorUuid: actor,
    actorName: "Mod",
    reason: "deleted",
    expiresAt: null,
  };
  const mining = {
    type: "staff_mining" as const,
    sourceSequence: 30,
    eventId: crypto.randomUUID(),
    occurredAt: late,
    playerUuid: uuid,
    playerName: "TestPlayer",
    world: "world",
    windowStart: early,
    diamondOre: 1,
    otherBlocks: 1,
    activeMs: 1000,
    placedOreExcluded: 0,
  };
  try {
    ingest([evidence, chunk, moderation, mining]);
    ingest([
      {
        type: "staff_safety_reset",
        sourceSequence: 11,
        eventId: crypto.randomUUID(),
        occurredAt: early,
        playerUuid: uuid,
      },
      {
        type: "staff_moderation_reset",
        sourceSequence: 20,
        eventId: crypto.randomUUID(),
        occurredAt: early,
        playerUuid: actor,
        source: "essentials",
      },
      {
        type: "staff_mining_reset",
        sourceSequence: 30,
        eventId: crypto.randomUUID(),
        occurredAt: early,
        playerUuid: uuid,
      },
    ]);
    ingest([
      { ...evidence, eventId: crypto.randomUUID() },
      { ...chunk, eventId: crypto.randomUUID(), chunkIndex: 1 },
      { ...moderation, eventId: crypto.randomUUID() },
      { ...mining, eventId: crypto.randomUUID() },
    ]);
    expect(store.getModeration(uuid)?.records).toHaveLength(0);
    expect(store.getEvidenceChunk(chunk.evidenceId, 0)).toBeNull();
    expect(store.getModeration(uuid)?.mining?.samples).toBe(0);
    // An older reset must not lower the stored watermark.
    ingest([
      {
        type: "staff_safety_reset",
        sourceSequence: 5,
        eventId: crypto.randomUUID(),
        occurredAt: late,
        playerUuid: uuid,
      },
    ]);
    ingest([{ ...evidence, eventId: crypto.randomUUID() }]);
    expect(store.getModeration(uuid)?.records).toHaveLength(0);
    ingest([
      {
        ...evidence,
        sourceSequence: 12,
        eventId: crypto.randomUUID(),
        occurredAt: early,
      },
    ]);
    expect(store.getModeration(uuid)?.records).toHaveLength(1);
    ingest([
      {
        ...moderation,
        sourceSequence: 21,
        eventId: crypto.randomUUID(),
        occurredAt: early,
      },
      {
        ...mining,
        sourceSequence: 31,
        eventId: crypto.randomUUID(),
        occurredAt: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    expect(store.getModeration(uuid)?.records).toHaveLength(2);
    expect(store.getModeration(uuid)?.mining?.samples).toBe(1);
  } finally {
    store.close();
  }
});

test("chunked moderation reconstructs full records and actor resets suppress delayed chunks", () => {
  const player = "00000000-0000-4000-8000-000000000123";
  const actor = "00000000-0000-4000-8000-000000000124";
  const now = "2026-11-22T20:00:00.000Z";
  const { store } = openSeededTestApps(new Date(now));
  const record = {
    type: "staff_moderation" as const,
    sourceSequence: 10,
    eventId: crypto.randomUUID(),
    occurredAt: now,
    playerUuid: player,
    source: "essentials" as const,
    actorUuid: actor,
    actorName: "Mod",
    action: "ban",
    expiresAt: null,
    reason: "Long reason 🐱",
  };
  const bytes = Buffer.from(JSON.stringify(record));
  const split = bytes.indexOf(Buffer.from("🐱")) + 2;
  const chunk = {
    type: "staff_moderation_chunk" as const,
    sourceSequence: 10,
    occurredAt: now,
    recordId: record.eventId,
    playerUuid: player,
    source: "essentials" as const,
    actorUuid: actor,
    actorName: "Mod",
    action: "ban",
    expiresAt: null,
    chunkCount: 2,
  };
  const batch = {
    schemaVersion: 3 as const,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: now,
    playerSnapshots: [
      { ...basePlayerSnapshot(player, now), playerName: "TestPlayer" },
    ],
    serverSnapshot: null,
    domainSnapshots: null,
  };
  try {
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...chunk,
          eventId: crypto.randomUUID(),
          chunkIndex: 1,
          data: bytes.subarray(split).toString("base64"),
        },
      ],
    });
    expect(store.getModeration(player)?.records).toHaveLength(0);
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...chunk,
          eventId: crypto.randomUUID(),
          chunkIndex: 0,
          data: bytes.subarray(0, split).toString("base64"),
        },
      ],
    });
    const summary = store.getModeration(player)?.records[0];
    expect(summary?.chunkCount).toBe(2);
    expect(summary?.event.type).toBe("staff_moderation");
    expect(
      (store.getEvidenceChunk(record.eventId, 0)?.text ?? "") +
        (store.getEvidenceChunk(record.eventId, 1)?.text ?? ""),
    ).toBe(bytes.toString());
    store.ingestBatch({
      ...batch,
      events: [
        {
          type: "staff_moderation_reset",
          sourceSequence: 10,
          eventId: crypto.randomUUID(),
          occurredAt: now,
          playerUuid: actor,
          source: "essentials",
        },
      ],
    });
    store.ingestBatch({
      ...batch,
      events: [
        {
          ...chunk,
          eventId: crypto.randomUUID(),
          chunkIndex: 0,
          data: bytes.subarray(0, split).toString("base64"),
        },
      ],
    });
    expect(store.getEvidenceChunk(record.eventId, 0)).toBeNull();
    expect(store.getModeration(player)?.records).toHaveLength(0);
  } finally {
    store.close();
  }
});
