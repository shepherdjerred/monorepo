import recurrenceVectors from "@shepherdjerred/facet-protocol/conformance/recurrence.vectors.json" with { type: "json" };
import { computeNextOccurrence } from "@shepherdjerred/facet-protocol/recurrence";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { Priority, RecurrenceBasis } from "../protocol/generated.ts";
import { buildTaskCompletionUpdate } from "../v1/recurrence.ts";
import { v1Routes } from "../v1/routes.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { effectiveTaskCivilDueDate } from "../v1/task-query.ts";

const RecurringTaskSchema = z.object({
  id: z.string(),
  due_date: z.string().optional(),
  due_datetime: z.string().optional(),
  is_recurring: z.boolean(),
  recurrence_rule: z.string().optional(),
  completed: z.boolean(),
  completed_at: z.string().optional(),
});

const AUTH = {
  "x-user-id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "content-type": "application/json",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

test.each([
  ["spring gap", "2026-03-07T10:30:00.000Z", "2026-03-08T10:30:00.000Z"],
  ["fall overlap", "2026-10-31T08:30:00.000Z", "2026-11-01T08:30:00.000Z"],
])(
  "resolves the %s with compatible DST disambiguation",
  (_caseName, dueDatetime, expected) => {
    const result = computeNextOccurrence({
      rule: "FREQ=DAILY",
      dueDatetime,
      dueTimezone: "America/Los_Angeles",
    });
    expect(result).toEqual({
      ended: false,
      nextDate: new Date(expected),
      updatedRule: "FREQ=DAILY",
    });
  },
);

describe("RFC 5545 Recurrence Calculator & Completion Advancement", () => {
  test("computes DAILY, WEEKLY BYDAY, MONTHLY BYMONTHDAY/-1, YEARLY, COUNT, and UNTIL", () => {
    // DAILY with INTERVAL=3
    const daily = computeNextOccurrence({
      rule: "FREQ=DAILY;INTERVAL=3",
      dueDate: "2026-03-10",
    });
    expect(daily.ended).toBe(false);
    if (!daily.ended) {
      expect(daily.nextDate.toISOString().slice(0, 10)).toBe("2026-03-13");
    }

    // WEEKLY with INTERVAL=2 and BYDAY=MO,WE,FR
    // 2026-11-16 is Monday -> next in same week is Wednesday 2026-11-18
    const weeklySameWeek = computeNextOccurrence({
      rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR",
      dueDate: "2026-11-16",
    });
    expect(weeklySameWeek.ended).toBe(false);
    if (!weeklySameWeek.ended) {
      expect(weeklySameWeek.nextDate.toISOString().slice(0, 10)).toBe(
        "2026-11-18",
      );
    }

    // 2026-11-20 is Friday -> jumps 2 weeks to Monday 2026-11-30
    const weeklyNextCycle = computeNextOccurrence({
      rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR",
      dueDate: "2026-11-20",
    });
    expect(weeklyNextCycle.ended).toBe(false);
    if (!weeklyNextCycle.ended) {
      expect(weeklyNextCycle.nextDate.toISOString().slice(0, 10)).toBe(
        "2026-11-30",
      );
    }

    // MONTHLY clamping Jan 31 -> Feb 28 and BYMONTHDAY=-1
    const monthlyClamp = computeNextOccurrence({
      rule: "FREQ=MONTHLY",
      dueDate: "2026-01-31",
    });
    expect(monthlyClamp.ended).toBe(false);
    if (!monthlyClamp.ended) {
      expect(monthlyClamp.nextDate.toISOString().slice(0, 10)).toBe(
        "2026-02-28",
      );
    }

    const monthlyByDay = computeNextOccurrence({
      rule: "DTSTART:20261001;FREQ=MONTHLY;BYMONTHDAY=1,15",
      dueDate: "2026-10-01",
    });
    expect(monthlyByDay.ended).toBe(false);
    if (!monthlyByDay.ended) {
      expect(monthlyByDay.nextDate.toISOString().slice(0, 10)).toBe(
        "2026-10-15",
      );
    }

    // YEARLY leap day clamping 2024-02-29 -> 2025-02-28
    const yearly = computeNextOccurrence({
      rule: "FREQ=YEARLY",
      dueDate: "2024-02-29",
    });
    expect(yearly.ended).toBe(false);
    if (!yearly.ended) {
      expect(yearly.nextDate.toISOString().slice(0, 10)).toBe("2025-02-28");
    }

    // COUNT decrements when > 1 and ends when COUNT=1
    const countDec = computeNextOccurrence({
      rule: "FREQ=DAILY;COUNT=2",
      dueDate: "2026-05-01",
    });
    expect(countDec).toEqual({
      ended: false,
      nextDate: new Date("2026-05-02T00:00:00.000Z"),
      updatedRule: "FREQ=DAILY;COUNT=1",
    });
    expect(
      computeNextOccurrence({
        rule: "FREQ=DAILY;COUNT=1",
        dueDate: "2026-05-02",
      }),
    ).toEqual({ ended: true });

    // UNTIL exhaustion
    expect(
      computeNextOccurrence({
        rule: "FREQ=DAILY;UNTIL=20260501",
        dueDate: "2026-05-01",
      }),
    ).toEqual({ ended: true });
  });

  describe("REST /close recurring advancement", () => {
    let store: InMemoryFacetStore;
    let app: Hono;

    beforeEach(() => {
      store = new InMemoryFacetStore();
      app = new Hono();
      app.route("/", v1Routes({ store }));
    });

    test("POST /api/v1/tasks/:id/close returns 204, advances recurring due_date, and completes on UNTIL exhaustion", async () => {
      const createdRes = await app.request("/api/v1/tasks", {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({
          title: "Daily vitamins",
          due_date: "2026-06-01",
          recurrence_rule: "FREQ=DAILY;UNTIL=20260602",
        }),
      });
      const created = RecurringTaskSchema.parse(await createdRes.json());

      const close1 = await app.request(`/api/v1/tasks/${created.id}/close`, {
        method: "POST",
        headers: AUTH,
      });
      expect(close1.status).toBe(204);

      const res1 = await app.request(`/api/v1/tasks/${created.id}`, {
        headers: AUTH,
      });
      const after1 = RecurringTaskSchema.parse(await res1.json());
      expect(after1.due_date).toBe("2026-06-02");
      expect(after1.completed).toBe(false);

      const close2 = await app.request(`/api/v1/tasks/${created.id}/close`, {
        method: "POST",
        headers: AUTH,
      });
      expect(close2.status).toBe(204);

      const res2 = await app.request(`/api/v1/tasks/${created.id}`, {
        headers: AUTH,
      });
      const after2 = RecurringTaskSchema.parse(await res2.json());
      expect(after2.completed).toBe(true);
      expect(after2.completed_at).toBeDefined();
    });
  });
});

type RecurrenceVector = (typeof recurrenceVectors.next_occurrence)[number];

function optionalStringField(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}

function parseVectorInput(input: RecurrenceVector["input"]) {
  const raw: Record<string, unknown> = input;
  const basisRaw = optionalStringField(raw, "basis");
  const basis: "Scheduled" | "Completion" | undefined =
    basisRaw === "Scheduled"
      ? "Scheduled"
      : basisRaw === "Completion"
        ? "Completion"
        : undefined;
  const completedRaw = optionalStringField(raw, "completed_at");
  return {
    rule: input.rule,
    dueDate: optionalStringField(raw, "due_date"),
    dueDatetime: optionalStringField(raw, "due_datetime"),
    dueTimezone: optionalStringField(raw, "due_timezone"),
    basis,
    completedAt:
      completedRaw === undefined ? undefined : new Date(completedRaw),
  };
}

function assertCompletionAdvancement(
  parsed: ReturnType<typeof parseVectorInput>,
  expected: RecurrenceVector["expected"],
): void {
  if (parsed.completedAt === undefined) {
    return;
  }
  const update = buildTaskCompletionUpdate(
    {
      id: "t-vec",
      user_id: "u-vec",
      project_id: "p-vec",
      title: "Vector task",
      description: "",
      priority: Priority.P4,
      child_order: 0,
      is_recurring: true,
      recurrence_rule: parsed.rule,
      label_ids: [],
      completed: false,
      is_deleted: false,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      ...(parsed.dueDate === undefined ? {} : { due_date: parsed.dueDate }),
      ...(parsed.dueDatetime === undefined
        ? {}
        : { due_datetime: parsed.dueDatetime }),
      ...(parsed.dueTimezone === undefined
        ? {}
        : { due_timezone: parsed.dueTimezone }),
      ...(parsed.basis === undefined
        ? {}
        : { recurrence_basis: RecurrenceBasis[parsed.basis] }),
    },
    parsed.completedAt,
  );
  if (expected.ended) {
    expect(update.completed).toBe(true);
    return;
  }
  expect(update.completed).toBe(false);
  expect(update.recurrenceRule).toBe(expected.updated_rule);
  const expectedDue = optionalStringField(expected, "expected_due_date");
  if (expectedDue !== undefined) {
    expect(update.dueDate?.toISOString().slice(0, 10)).toBe(expectedDue);
  }
}

describe("Shared recurrence & effective_civil_day conformance vectors", () => {
  test.each(recurrenceVectors.effective_civil_day)(
    "effectiveTaskCivilDueDate: $id",
    ({ input, expected }) => {
      const dueDate = input.due_date ?? undefined;
      const dueDatetime = input.due_datetime ?? undefined;
      expect(
        effectiveTaskCivilDueDate(
          {
            ...(dueDate === undefined ? {} : { due_date: dueDate }),
            ...(dueDatetime === undefined ? {} : { due_datetime: dueDatetime }),
          },
          input.viewerTimeZone,
        ),
      ).toBe(expected);
    },
  );

  test.each(recurrenceVectors.next_occurrence)(
    "recurrence vector: $id",
    ({ input, expected }) => {
      const parsed = parseVectorInput(input);
      const next = computeNextOccurrence(parsed);

      if (expected.ended) {
        expect(next).toEqual({ ended: true });
      } else {
        expect(expected.next_date).toBeTypeOf("string");
        expect(expected.updated_rule).toBeTypeOf("string");
        expect(next).toEqual({
          ended: false,
          nextDate: new Date(expected.next_date ?? ""),
          updatedRule: expected.updated_rule ?? "",
        });
      }

      assertCompletionAdvancement(parsed, expected);
    },
  );
});
