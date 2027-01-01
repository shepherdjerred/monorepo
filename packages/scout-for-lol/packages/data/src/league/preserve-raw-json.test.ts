import { expect, test } from "vitest";
import { z } from "zod";
import { preserveRawJson, withoutUnknownFields } from "./preserve-raw-json.ts";
import {
  RawInfoSchema,
  RawMatchSchema,
  RawMetadataSchema,
} from "./raw-match.schema.ts";
import { RawTimelineSchema } from "./raw-timeline.schema.ts";

test("validates known fields while retaining nested future fields, missing values and nulls", () => {
  const schema = preserveRawJson(
    z.strictObject({
      nested: z.strictObject({ id: z.number(), value: z.number().optional() }),
      rows: z.array(z.object({ name: z.string() })),
    }),
  );
  const raw = {
    nested: { id: 1, future: { values: [null, 3, 1] } },
    rows: [{ name: "one", extra: null }],
    unknown: true,
  };
  expect(schema.parse(raw)).toEqual(raw);
  expect(schema.safeParse({ ...raw, nested: { id: "broken" } }).success).toBe(
    false,
  );
  expect(raw).toHaveProperty("nested.future.values", [null, 3, 1]);
});

test("keeps every captured match field, including future nested participant data", async () => {
  const raw = await Bun.file(
    `${import.meta.dir}/../../../../testdata/rift.json`,
  ).json();
  raw.info.participants[0].futureRiotField = { nested: [null, { flag: true }] };
  raw.metadata.futureMetadata = "retained";
  expect(RawMatchSchema.parse(raw)).toEqual(raw);
});

test("timeline preserves future events, nested damage, frame stats, empty arrays and null first frames", () => {
  const raw = {
    metadata: {
      dataVersion: "2",
      matchId: "NA1_123",
      participants: ["account".padEnd(78, "x")],
      future: null,
    },
    info: {
      frameInterval: 60_000,
      gameId: 123,
      participants: [{ participantId: 1, puuid: "account".padEnd(78, "x") }],
      frames: [
        { timestamp: 0, participantFrames: null, events: [] },
        {
          timestamp: 60_000,
          participantFrames: {},
          events: [
            {
              timestamp: 12,
              type: "FUTURE_EVENT",
              damage: [{ magic: 10, future: null }],
            },
          ],
          futureStats: { precision: 0.125 },
        },
      ],
    },
  };
  expect(RawTimelineSchema.parse(raw)).toEqual(raw);
});

test("drops unknown fields at every depth and refuses a broken known one", async () => {
  const known = await Bun.file(
    `${import.meta.dir}/../../../../testdata/rift.json`,
  ).json();
  const schema = z.strictObject({
    metadata: RawMetadataSchema,
    info: RawInfoSchema,
  });
  const raw = structuredClone(known);
  raw.extra = "name";
  raw.info.extra = "name";
  raw.info.teams[0].extra = "name";
  raw.info.participants[0].extra = { deep: "name" };
  raw.info.participants[1].perks.extra = "name";
  raw.info.participants[1].challenges.extra = "name";
  expect(withoutUnknownFields(schema, raw)).toEqual(known);

  raw.info.participants[0].kills = "broken";
  expect(() => withoutUnknownFields(schema, raw)).toThrow();
});
