import { z } from "zod";

/** Hard ceiling for serialized UTF-8 artifact state payloads (64 KiB). */
export const MAX_STATE_BYTES = 64 * 1024;
/** Maximum nesting depth allowed inside an artifact state JSON document. */
export const MAX_STATE_DEPTH = 8;

/** Property names rejected at every nesting level of artifact state objects. */
export const FORBIDDEN_STATE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const MAX_COMMENT_JSON_CHARS = 12_000;
const MAX_SUMMARY_FIELDS = 25;

export type StatePrimitive = string | number | boolean | null;
export type StateJsonValue =
  | StatePrimitive
  | StateJsonValue[]
  | { [key: string]: StateJsonValue };
export type StateObject = Record<string, StateJsonValue>;

const encoder = new TextEncoder();

type ValidationIssue = {
  readonly path: readonly (string | number)[];
  readonly message: string;
};

function checkPlainValue(
  value: unknown,
  depth: number,
  path: readonly (string | number)[],
): ValidationIssue | null {
  if (depth > MAX_STATE_DEPTH) {
    return {
      path,
      message: `state exceeds maximum nesting depth (${String(MAX_STATE_DEPTH)})`,
    };
  }
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return null;
    case "number":
      return Number.isFinite(value)
        ? null
        : { path, message: "state numbers must be finite" };
    case "object":
      return Array.isArray(value)
        ? checkPlainArray(value, depth, path)
        : checkPlainObject(value, depth, path);
    case "undefined":
    case "bigint":
    case "symbol":
    case "function":
      return { path, message: "state must contain only JSON values" };
  }
  return { path, message: "state must contain only JSON values" };
}

function checkPlainArray(
  items: readonly unknown[],
  depth: number,
  path: readonly (string | number)[],
): ValidationIssue | null {
  for (const [index, item] of items.entries()) {
    const issue = checkPlainValue(item, depth + 1, [...path, index]);
    if (issue !== null) return issue;
  }
  return null;
}

function checkPlainObject(
  value: object,
  depth: number,
  path: readonly (string | number)[],
): ValidationIssue | null {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) {
    return { path, message: "state must contain only plain objects" };
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_STATE_KEYS.has(key)) {
      return { path: [...path, key], message: `forbidden key ${key}` };
    }
    const child: unknown = Reflect.get(value, key);
    const issue = checkPlainValue(child, depth + 1, [...path, key]);
    if (issue !== null) return issue;
  }
  return null;
}

const StateJsonValueSchema: z.ZodType<StateJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().refine(Number.isFinite, "state numbers must be finite"),
    z.boolean(),
    z.null(),
    z.array(StateJsonValueSchema),
    z.record(z.string(), StateJsonValueSchema),
  ]),
);

/**
 * Validated artifact state payload: a plain JSON object (not an array or
 * primitive), depth `<= 8`, UTF-8 serialized size `<= 64 KiB`, with prototype
 * keys (`__proto__`, `constructor`, `prototype`) rejected BEFORE `z.record`
 * clones properties.
 */
export const StateObjectSchema: z.ZodType<StateObject> = z
  .unknown()
  .superRefine((raw, context) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      context.addIssue({
        code: "custom",
        message: "state must be a plain JSON object",
      });
      return;
    }
    const issue = checkPlainObject(raw, 1, []);
    if (issue !== null) {
      context.addIssue({
        code: "custom",
        path: [...issue.path],
        message: issue.message,
      });
      return;
    }
    const bytes = encoder.encode(JSON.stringify(raw)).length;
    if (bytes > MAX_STATE_BYTES) {
      context.addIssue({
        code: "custom",
        message: `state exceeds ${String(MAX_STATE_BYTES)} bytes (${String(bytes)} bytes)`,
      });
    }
  })
  .pipe(z.record(z.string(), StateJsonValueSchema));

/** Merges top-level keys of `patch` onto `base` without mutating either input. */
export function mergeStatePatch(
  base: Readonly<StateObject>,
  patch: Readonly<StateObject>,
): StateObject {
  const merged = new Map<string, StateJsonValue>(Object.entries(base));
  for (const [key, value] of Object.entries(patch)) {
    if (!FORBIDDEN_STATE_KEYS.has(key)) {
      merged.set(key, value);
    }
  }
  return Object.fromEntries(merged);
}

function summarizeValue(value: StateJsonValue): string {
  if (typeof value === "string") {
    const collapsed = value.replaceAll(/\s+/gu, " ").trim();
    return collapsed.length > 80 ? `${collapsed.slice(0, 77)}…` : collapsed;
  }
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  const encoded = JSON.stringify(value);
  return encoded.length > 80 ? `${encoded.slice(0, 77)}…` : encoded;
}

/**
 * Formats a human-readable Markdown comment summarizing submitted artifact
 * responses so reviewers and waiting agents see both a quick bullet summary
 * and structured JSON (bounded safely below the 20,000-char comment limit).
 */
export function formatStateSubmissionComment(options: {
  readonly artifactId: string;
  readonly revision: number;
  readonly data: Readonly<StateObject>;
  readonly summary?: string | undefined;
}): string {
  const { artifactId, revision, data, summary } = options;
  const heading =
    summary !== undefined && summary.trim() !== ""
      ? `**Submitted responses (rev ${String(revision)}):** ${summary.trim()}`
      : `**Submitted responses (rev ${String(revision)})**`;
  const entries = Object.entries(data);
  const lines: string[] = [heading];

  if (entries.length > 0) {
    lines.push("");
    for (const [key, value] of entries.slice(0, MAX_SUMMARY_FIELDS)) {
      lines.push(`- \`${key}\`: ${summarizeValue(value)}`);
    }
    if (entries.length > MAX_SUMMARY_FIELDS) {
      lines.push(
        `- …and ${String(entries.length - MAX_SUMMARY_FIELDS)} more fields`,
      );
    }
  }

  const pretty = JSON.stringify(data, null, 2);
  if (pretty.length <= MAX_COMMENT_JSON_CHARS) {
    lines.push("", "```json", pretty, "```");
  } else {
    lines.push(
      "",
      `State payload is ${String(pretty.length)} characters; read the full JSON with \`toolkit artifacts state ${artifactId} --json\`.`,
    );
  }
  return lines.join("\n");
}
