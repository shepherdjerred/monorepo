import { describe, expect, test } from "vitest";
import captureVectors from "./conformance/capture.vectors.json" with { type: "json" };
import conformanceSchema from "./conformance/conformance.schema.json" with { type: "json" };
import filterVectors from "./conformance/filters.vectors.json" with { type: "json" };
import recurrenceVectors from "./conformance/recurrence.vectors.json" with { type: "json" };
import viewVectors from "./conformance/views.vectors.json" with { type: "json" };
import {
  computeNextOccurrence,
  effectiveCivilDay,
  isValidCivilDay,
  taskCompletion,
  type TaskCompletion,
} from "./recurrence/index.ts";
import { type JsonSchema, validateAgainstSchema } from "./schema-validator.ts";

type NextOccurrenceVector = (typeof recurrenceVectors.next_occurrence)[number];

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Narrows the optional vector fields the JSON module type only partly knows. */
function optionalInput(input: NextOccurrenceVector["input"]) {
  const basis =
    "basis" in input &&
    (input.basis === "Scheduled" || input.basis === "Completion")
      ? input.basis
      : undefined;
  const completedAt =
    "completed_at" in input ? text(input.completed_at) : undefined;
  return {
    dueDate: "due_date" in input ? text(input.due_date) : undefined,
    dueDatetime: "due_datetime" in input ? text(input.due_datetime) : undefined,
    dueTimezone: "due_timezone" in input ? text(input.due_timezone) : undefined,
    basis,
    completedAt: completedAt === undefined ? undefined : new Date(completedAt),
  } as const;
}

function expectCompletion(
  completion: TaskCompletion,
  expected: NextOccurrenceVector["expected"],
): void {
  if (expected.ended) {
    expect(completion.kind).toBe("completed");
    return;
  }
  expect(completion.kind).toBe("advanced");
  if (
    completion.kind === "advanced" &&
    "expected_due_date" in expected &&
    expected.expected_due_date !== null
  ) {
    expect(completion.dueDate?.toISOString().slice(0, 10)).toBe(
      expected.expected_due_date,
    );
  }
}

describe("conformance vector schema validation", () => {
  const schema: JsonSchema = conformanceSchema;

  const files: readonly {
    readonly name: string;
    readonly def: string;
    readonly doc: unknown;
  }[] = [
    {
      name: "capture.vectors.json",
      def: "captureVectors",
      doc: captureVectors,
    },
    {
      name: "filters.vectors.json",
      def: "filterVectors",
      doc: filterVectors,
    },
    {
      name: "recurrence.vectors.json",
      def: "recurrenceVectors",
      doc: recurrenceVectors,
    },
    {
      name: "views.vectors.json",
      def: "viewVectors",
      doc: viewVectors,
    },
  ];

  test.each(files)(
    "$name conforms to conformance.schema.json (root & $def)",
    ({ def, doc }) => {
      expect(validateAgainstSchema(doc, schema, schema)).toEqual([]);
      expect(
        validateAgainstSchema(doc, { $ref: `#/$defs/${def}` }, schema),
      ).toEqual([]);
    },
  );

  test("rejects unknown top-level properties in strict schema validation", () => {
    const invalid = { ...captureVectors, unexpected_field: true };
    expect(
      validateAgainstSchema(invalid, schema, schema).length,
    ).toBeGreaterThan(0);
  });

  test("capture literal_spans match exact substrings of input", () => {
    for (const vector of captureVectors.vectors) {
      if (!("literal_spans" in vector) || vector.literal_spans === undefined) {
        continue;
      }
      for (const span of vector.literal_spans) {
        expect(vector.input.slice(span.start, span.end)).toBe(span.text);
      }
    }
  });
});

describe("recurrence conformance vectors", () => {
  test.each(recurrenceVectors.effective_civil_day)(
    "effective_civil_day: $id",
    ({ input, expected }) => {
      const actual = effectiveCivilDay(
        {
          due_date: input.due_date,
          due_datetime: input.due_datetime,
        },
        input.viewerTimeZone,
      );
      expect(actual).toBe(expected);
    },
  );

  test.each(recurrenceVectors.next_occurrence)(
    "next_occurrence: $id",
    ({ input, expected }) => {
      const { dueDate, dueDatetime, dueTimezone, basis, completedAt } =
        optionalInput(input);

      const result = computeNextOccurrence({
        rule: input.rule,
        dueDate,
        dueDatetime,
        dueTimezone,
        basis,
        completedAt,
      });

      if (expected.ended) {
        expect(result).toEqual({ ended: true });
      } else {
        expect(result.ended).toBe(false);
        if (!result.ended) {
          expect(result.nextDate.toISOString()).toBe(expected.next_date);
          expect(result.updatedRule).toBe(expected.updated_rule);
        }
      }

      if (completedAt !== undefined) {
        expectCompletion(
          taskCompletion(
            {
              is_recurring: true,
              recurrence_rule: input.rule,
              due_date: dueDate,
              due_datetime: dueDatetime,
              due_timezone: dueTimezone,
              recurrence_basis: basis,
            },
            completedAt,
          ),
          expected,
        );
      }
    },
  );

  test("isValidCivilDay and effectiveCivilDay handle years 0000 through 9999 accurately", () => {
    expect(isValidCivilDay("0000-01-01")).toBe(true);
    expect(isValidCivilDay("0000-02-29")).toBe(true);
    expect(isValidCivilDay("0001-02-29")).toBe(false);
    expect(isValidCivilDay("0050-06-15")).toBe(true);
    expect(isValidCivilDay("0099-12-31")).toBe(true);
    expect(isValidCivilDay("0100-02-29")).toBe(false);
    expect(isValidCivilDay("2026-02-29")).toBe(false);
    expect(isValidCivilDay("9999-12-31")).toBe(true);

    expect(effectiveCivilDay({ due_date: "0000-02-29" }, "UTC")).toBe(
      "0000-02-29",
    );
    expect(effectiveCivilDay({ due_date: "0042-07-04" }, "UTC")).toBe(
      "0042-07-04",
    );
    expect(effectiveCivilDay({ due_date: "0099-12-31" }, "UTC")).toBe(
      "0099-12-31",
    );
    expect(effectiveCivilDay({ due_date: "0001-02-29" }, "UTC")).toBeNull();
  });
});
