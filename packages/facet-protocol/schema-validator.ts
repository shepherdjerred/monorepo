export type JsonSchema = {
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

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== typeof b ||
    a === null ||
    b === null ||
    typeof a !== "object"
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => key in bRec && deepEqual(aRec[key], bRec[key]));
}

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

export function validateAgainstSchema(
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

  if ("const" in schema && !deepEqual(value, schema.const)) {
    errors.push(
      `${instancePath}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`,
    );
  }

  if (
    schema.enum !== undefined &&
    !schema.enum.some((option) => deepEqual(value, option))
  ) {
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
