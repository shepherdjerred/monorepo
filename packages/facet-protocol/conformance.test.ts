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
} from "./recurrence/index.ts";

type JsonSchema = {
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minItems?: number;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  oneOf?: JsonSchema[];
};

function resolveRef(root: JsonSchema, ref: string): JsonSchema {
  if (!ref.startsWith("#/$defs/")) {
    throw new Error(`Unsupported JSON Schema $ref: ${ref}`);
  }
  const key = ref.slice("#/$defs/".length);
  const target = root.$defs?.[key];
  if (target === undefined) {
    throw new Error(`Unresolved JSON Schema $ref: ${ref}`);
  }
  return target;
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return (
        typeof value === "object" && value !== null && !Array.isArray(value)
      );
    default:
      throw new Error(`Unsupported JSON Schema type: ${expected}`);
  }
}

function validateAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  root: JsonSchema,
  instancePath = "$",
): string[] {
  if (schema.$ref !== undefined) {
    return validateAgainstSchema(
      value,
      resolveRef(root, schema.$ref),
      root,
      instancePath,
    );
  }

  const errors: string[] = [];

  if (schema.oneOf !== undefined) {
    const branchErrors = schema.oneOf.map((branch) =>
      validateAgainstSchema(value, branch, root, instancePath),
    );
    const matches = branchErrors.filter((errs) => errs.length === 0).length;
    if (matches !== 1) {
      errors.push(
        `${instancePath}: expected exactly 1 oneOf branch to match, got ${String(matches)}`,
      );
    }
    return errors;
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((candidate) => matchesType(value, candidate))) {
      errors.push(
        `${instancePath}: expected type ${allowed.join("|")}, got ${JSON.stringify(value)}`,
      );
      return errors;
    }
  }

  if ("const" in schema && value !== schema.const) {
    errors.push(
      `${instancePath}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`,
    );
  }

  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push(
      `${instancePath}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`,
    );
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(
        `${instancePath}: string shorter than minLength ${String(schema.minLength)}`,
      );
    }
    if (
      schema.pattern !== undefined &&
      !new RegExp(schema.pattern, "u").test(value)
    ) {
      errors.push(
        `${instancePath}: string ${JSON.stringify(value)} does not match /${schema.pattern}/`,
      );
    }
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(
        `${instancePath}: ${String(value)} < minimum ${String(schema.minimum)}`,
      );
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(
        `${instancePath}: ${String(value)} > maximum ${String(schema.maximum)}`,
      );
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(
        `${instancePath}: array length ${String(value.length)} < minItems ${String(schema.minItems)}`,
      );
    }
    if (schema.items !== undefined) {
      for (let i = 0; i < value.length; i += 1) {
        errors.push(
          ...validateAgainstSchema(
            value[i],
            schema.items,
            root,
            `${instancePath}[${String(i)}]`,
          ),
        );
      }
    }
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const req of schema.required ?? []) {
      if (!(req in record)) {
        errors.push(`${instancePath}: missing required property '${req}'`);
      }
    }
    const props = schema.properties ?? {};
    for (const [key, propValue] of Object.entries(record)) {
      const propSchema = props[key];
      if (propSchema !== undefined) {
        errors.push(
          ...validateAgainstSchema(
            propValue,
            propSchema,
            root,
            `${instancePath}.${key}`,
          ),
        );
      } else if (schema.additionalProperties === false) {
        errors.push(`${instancePath}: unexpected property '${key}'`);
      }
    }
  }

  return errors;
}

describe("conformance vector schema validation", () => {
  const schema = conformanceSchema as JsonSchema;

  const files: ReadonlyArray<{
    readonly name: string;
    readonly def: string;
    readonly doc: unknown;
  }> = [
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
      const dueDate =
        "due_date" in input && typeof input.due_date === "string"
          ? input.due_date
          : undefined;
      const dueDatetime =
        "due_datetime" in input && typeof input.due_datetime === "string"
          ? input.due_datetime
          : undefined;
      const dueTimezone =
        "due_timezone" in input && typeof input.due_timezone === "string"
          ? input.due_timezone
          : undefined;
      const basis =
        "basis" in input &&
        (input.basis === "Scheduled" || input.basis === "Completion")
          ? input.basis
          : undefined;
      const completedAt =
        "completed_at" in input && typeof input.completed_at === "string"
          ? new Date(input.completed_at)
          : undefined;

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
        const completion = taskCompletion(
          {
            is_recurring: true,
            recurrence_rule: input.rule,
            due_date: dueDate,
            due_datetime: dueDatetime,
            due_timezone: dueTimezone,
            recurrence_basis: basis,
          },
          completedAt,
        );
        if (expected.ended) {
          expect(completion.kind).toBe("completed");
        } else {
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
