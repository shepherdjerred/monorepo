import { expect, test } from "vitest";
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { invalidEvents } from "./invalid-events.ts";

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";

function issuesFor(batch: unknown) {
  const parsed = IngestBatchSchema.safeParse(batch);
  if (parsed.success) throw new Error("the batch was expected to be invalid");
  return parsed.error.issues;
}

test("names each invalid event once, with why it was refused", () => {
  const batch = {
    events: [
      { eventId: FIRST, type: "no_such_event" },
      { eventId: SECOND, type: "no_such_event" },
    ],
  };
  const found = invalidEvents(batch, issuesFor(batch));

  expect(found.map((event) => event.eventId)).toEqual([FIRST, SECOND]);
  for (const event of found) expect(event.reason).toContain("type");
});

test("ignores problems with the batch itself and events without an ID", () => {
  const batch = { schemaVersion: 1, events: [{ type: "no_such_event" }] };

  expect(invalidEvents(batch, issuesFor(batch))).toEqual([]);
  expect(invalidEvents({}, issuesFor({}))).toEqual([]);
});
