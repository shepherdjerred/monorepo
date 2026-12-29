/**
 * Deterministic canonical JSON serialization following RFC 8785 (JCS)
 * UTF-16 code-unit key ordering.
 */

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function serializeNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new TypeError(
      `Cannot serialize non-finite number (${String(value)}) as canonical JSON`,
    );
  }
  return JSON.stringify(Object.is(value, -0) ? 0 : value);
}

function serializeObject(
  value: object,
  seen: Set<object>,
  inArray: boolean,
): string {
  const toJson: unknown = Reflect.get(value, "toJSON");
  if (typeof toJson === "function") {
    const converted: unknown = Reflect.apply(toJson, value, []);
    if (converted !== value) {
      return serializeValue(converted, seen, inArray);
    }
  }
  if (seen.has(value)) {
    throw new TypeError(
      "Cannot serialize circular structure as canonical JSON",
    );
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items = Array.from(value, (entry: unknown) =>
        serializeValue(entry, seen, true),
      );
      return `[${items.join(",")}]`;
    }
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .toSorted(([left], [right]) => compareCodeUnits(left, right))
      .map(
        ([key, entry]) =>
          `${JSON.stringify(key)}:${serializeValue(entry, seen, false)}`,
      );
    return `{${entries.join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

function serializeValue(
  value: unknown,
  seen: Set<object>,
  inArray: boolean,
): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return serializeNumber(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) {
    if (inArray) return "null";
    throw new TypeError("Cannot serialize undefined as canonical JSON");
  }
  if (typeof value === "object") {
    return serializeObject(value, seen, inArray);
  }
  throw new TypeError(
    `Cannot serialize value of type ${typeof value} as canonical JSON`,
  );
}

/**
 * Serialize a JSON-compatible value with object keys sorted at every depth
 * by UTF-16 code units (RFC 8785 / JCS).
 */
export function canonicalJson(value: unknown): string {
  return serializeValue(value, new Set<object>(), false);
}
