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

/** The own enumerable properties of a JSON object, or undefined otherwise. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(value));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  const aRec = asRecord(a);
  const bRec = asRecord(b);
  if (aRec === undefined || bRec === undefined) return false;
  const aKeys = Object.keys(aRec);
  if (aKeys.length !== Object.keys(bRec).length) return false;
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
      return asRecord(value) !== undefined;
    default:
      throw new Error(`Unsupported JSON Schema type: ${expected}`);
  }
}

type Instance = {
  readonly schema: JsonSchema;
  readonly root: JsonSchema;
  readonly path: string;
};

function oneOfErrors(
  value: unknown,
  branches: JsonSchema[],
  { root, path }: Instance,
): string[] {
  const matches = branches.filter(
    (branch) => validateAgainstSchema(value, branch, root, path).length === 0,
  ).length;
  return matches === 1
    ? []
    : [
        `${path}: expected exactly 1 oneOf branch to match, got ${String(matches)}`,
      ];
}

function literalErrors(value: unknown, { schema, path }: Instance): string[] {
  const errors: string[] = [];
  if ("const" in schema && !deepEqual(value, schema.const)) {
    errors.push(
      `${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`,
    );
  }
  if (
    schema.enum !== undefined &&
    !schema.enum.some((option) => deepEqual(value, option))
  ) {
    errors.push(
      `${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`,
    );
  }
  return errors;
}

function stringErrors(value: string, { schema, path }: Instance): string[] {
  const errors: string[] = [];
  if (schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(
      `${path}: string shorter than minLength ${String(schema.minLength)}`,
    );
  }
  if (
    schema.pattern !== undefined &&
    !new RegExp(schema.pattern, "u").test(value)
  ) {
    errors.push(
      `${path}: string ${JSON.stringify(value)} does not match /${schema.pattern}/`,
    );
  }
  return errors;
}

function numberErrors(value: number, { schema, path }: Instance): string[] {
  const errors: string[] = [];
  if (schema.minimum !== undefined && value < schema.minimum) {
    errors.push(
      `${path}: ${String(value)} < minimum ${String(schema.minimum)}`,
    );
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    errors.push(
      `${path}: ${String(value)} > maximum ${String(schema.maximum)}`,
    );
  }
  return errors;
}

function arrayErrors(
  value: readonly unknown[],
  { schema, root, path }: Instance,
): string[] {
  const errors: string[] = [];
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    errors.push(
      `${path}: array length ${String(value.length)} < minItems ${String(schema.minItems)}`,
    );
  }
  const { items } = schema;
  if (items !== undefined) {
    for (const [i, item] of value.entries()) {
      errors.push(
        ...validateAgainstSchema(item, items, root, `${path}[${String(i)}]`),
      );
    }
  }
  return errors;
}

function objectErrors(
  record: Record<string, unknown>,
  { schema, root, path }: Instance,
): string[] {
  const errors: string[] = [];
  for (const req of schema.required ?? []) {
    if (!(req in record)) {
      errors.push(`${path}: missing required property '${req}'`);
    }
  }
  const props = schema.properties ?? {};
  for (const [key, propValue] of Object.entries(record)) {
    const propSchema = props[key];
    if (propSchema !== undefined) {
      errors.push(
        ...validateAgainstSchema(propValue, propSchema, root, `${path}.${key}`),
      );
    } else if (schema.additionalProperties === false) {
      errors.push(`${path}: unexpected property '${key}'`);
    }
  }
  return errors;
}

/** Checks that depend on the runtime shape of `value`. */
function shapeErrors(value: unknown, instance: Instance): string[] {
  if (typeof value === "string") return stringErrors(value, instance);
  if (typeof value === "number") return numberErrors(value, instance);
  if (Array.isArray(value)) return arrayErrors(value, instance);
  const record = asRecord(value);
  return record === undefined ? [] : objectErrors(record, instance);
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

  const instance = { schema, root, path: instancePath };

  if (schema.oneOf !== undefined) {
    return oneOfErrors(value, schema.oneOf, instance);
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((candidate) => matchesType(value, candidate))) {
      return [
        `${instancePath}: expected type ${allowed.join("|")}, got ${JSON.stringify(value)}`,
      ];
    }
  }

  return [...literalErrors(value, instance), ...shapeErrors(value, instance)];
}
