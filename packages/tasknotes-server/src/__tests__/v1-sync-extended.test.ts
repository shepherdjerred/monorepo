import { Hono } from "hono";
import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  tasksCreatedTotal,
  tasksDeletedTotal,
  tasksUpdatedTotal,
} from "../metrics.ts";
import { v1Routes } from "../v1/routes.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { sanitizeSavepointName } from "../v1/stores/prisma-helpers.ts";

const FilterWireSchema = z.object({
  id: z.string(),
  name: z.string(),
  query: z.string(),
  color: z.string(),
  is_favorite: z.boolean(),
  is_deleted: z.boolean(),
});

const SyncPayloadSchema = z.object({
  sync_token: z.string(),
  full_sync: z.boolean(),
  temp_id_mapping: z.record(z.string(), z.string()),
  sync_status: z.record(z.string(), z.string()),
  filters: z.array(FilterWireSchema),
});

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function headersFor(userId = USER_A): Record<string, string> {
  return {
    "x-user-id": userId,
    "content-type": "application/json",
  };
}

async function postSync(
  app: Hono,
  body: unknown,
  userId = USER_A,
): Promise<z.infer<typeof SyncPayloadSchema>> {
  const res = await app.request("/api/v1/sync", {
    method: "POST",
    headers: headersFor(userId),
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return SyncPayloadSchema.parse(await res.json());
}

async function readCounterValue(counter: {
  get: () => Promise<{ values: { value: number }[] }>;
}): Promise<number> {
  const metric = await counter.get();
  return metric.values[0]?.value ?? 0;
}

describe("v1 HTTP Boundary, Retired Reminders & Metrics", () => {
  let app: Hono;

  beforeEach(() => {
    const store = new InMemoryFacetStore();
    app = new Hono();
    app.route("/", v1Routes({ store }));
  });

  test("retires reminders over sync and REST while exposing REST filters", async () => {
    const created = await postSync(app, {
      resource_types: ["tasks", "reminders", "filters"],
      commands: [
        {
          uuid: "c-task-r",
          temp_id: "tmp-task-r",
          command: { type: "TaskAdd", args: { title: "Flight check-in" } },
        },
        {
          uuid: "c-rem-retired",
          temp_id: "tmp-rem-1",
          command: {
            type: "ReminderAdd",
            args: {
              task_id: "tmp-task-r",
              reminder_type: "absolute",
              due_datetime: "2026-12-01T09:00:00.000Z",
            },
          },
        },
      ],
    });

    expect(created.sync_status["c-task-r"]).toBe("ok");
    expect(created.sync_status["c-rem-retired"]).toMatch(/^error:/);
    expect("reminders" in created).toBe(false);

    const remRes = await app.request("/api/v1/reminders", {
      headers: headersFor(),
    });
    expect(remRes.status).toBe(404);

    const fltCreateRes = await app.request("/api/v1/filters", {
      method: "POST",
      headers: headersFor(),
      body: JSON.stringify({ name: "REST Filter", query: "overdue" }),
    });
    expect(fltCreateRes.status).toBe(200);
    const listFltRes = await app.request("/api/v1/filters", {
      headers: headersFor(),
    });
    expect(
      z.array(FilterWireSchema).parse(await listFltRes.json()),
    ).toHaveLength(1);
  });

  test("rejects malformed JSON and invalid sync schema with HTTP 400", async () => {
    const badJsonRes = await app.request("/api/v1/sync", {
      method: "POST",
      headers: headersFor(),
      body: "{not-valid-json",
    });
    expect(badJsonRes.status).toBe(400);

    const badSchemaRes = await app.request("/api/v1/sync", {
      method: "POST",
      headers: headersFor(),
      body: JSON.stringify({ commands: "not-an-array" }),
    });
    expect(badSchemaRes.status).toBe(400);
  });

  test("increments Prometheus task counters and sanitizes savepoint names", async () => {
    const beforeCreated = await readCounterValue(tasksCreatedTotal);
    const beforeUpdated = await readCounterValue(tasksUpdatedTotal);
    const beforeDeleted = await readCounterValue(tasksDeletedTotal);

    const added = await postSync(app, {
      commands: [
        {
          uuid: "ua-add",
          temp_id: "tmp-ua-task",
          command: { type: "TaskAdd", args: { title: "Metric Task" } },
        },
      ],
    });
    const taskId = added.temp_id_mapping["tmp-ua-task"] ?? "";

    await postSync(app, {
      commands: [
        {
          uuid: "ua-upd",
          command: {
            type: "TaskUpdate",
            args: { id: taskId, title: "Metric Task v2" },
          },
        },
        {
          uuid: "ua-del",
          command: { type: "TaskDelete", args: { id: taskId } },
        },
      ],
    });

    expect(await readCounterValue(tasksCreatedTotal)).toBe(beforeCreated + 1);
    expect(await readCounterValue(tasksUpdatedTotal)).toBe(beforeUpdated + 1);
    expect(await readCounterValue(tasksDeletedTotal)).toBe(beforeDeleted + 1);
    expect(sanitizeSavepointName("a1b2-c3d4; DROP TABLE")).toBe(
      "sp_a1b2_c3d4__DROP_TABLE",
    );
  });
});
