import { z } from "zod";
import { FORBIDDEN_STATE_KEYS } from "./state.ts";

const OptionObjectSchema = z.strictObject({
  value: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
});

const RawOptionSchema = z.union([z.string().min(1), OptionObjectSchema]);

export type DecisionOption = {
  readonly value: string;
  readonly label: string;
  readonly description?: string | undefined;
};

const FieldTypeSchema = z.enum([
  "radio",
  "checkbox",
  "select",
  "text",
  "textarea",
  "number",
  "date",
]);
export type DecisionFieldType = z.infer<typeof FieldTypeSchema>;

const RawFieldSchema = z.strictObject({
  name: z
    .string()
    .regex(/^[\w.-]{1,80}$/u)
    .refine(
      (value) => !FORBIDDEN_STATE_KEYS.has(value),
      "field name cannot be a reserved prototype property",
    ),
  label: z.string().trim().min(1).max(200),
  type: FieldTypeSchema.default("text"),
  required: z.boolean().optional(),
  options: z.array(RawOptionSchema).max(50).optional(),
  placeholder: z.string().max(300).optional(),
  hint: z.string().max(400).optional(),
  default: z
    .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
    .optional(),
});

const RawDecisionSchema = z
  .strictObject({
    id: z.string().max(80).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(1000).optional(),
    fields: z.array(RawFieldSchema).min(1).max(50),
  })
  .superRefine((value, context) => {
    const seen = new Set<string>();
    for (const [index, field] of value.fields.entries()) {
      if (seen.has(field.name)) {
        context.addIssue({
          code: "custom",
          path: ["fields", index, "name"],
          message: `duplicate field name "${field.name}"`,
        });
      } else {
        seen.add(field.name);
      }
    }
  });

export type DecisionField = {
  readonly name: string;
  readonly label: string;
  readonly type: DecisionFieldType;
  readonly required?: boolean | undefined;
  readonly options: readonly DecisionOption[];
  readonly placeholder?: string | undefined;
  readonly hint?: string | undefined;
  readonly defaultValue?:
    | string
    | number
    | boolean
    | readonly string[]
    | undefined;
};

export type DecisionSpec = {
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly fields: readonly DecisionField[];
};

export type DecisionParseResult =
  | { readonly ok: true; readonly spec: DecisionSpec }
  | { readonly ok: false; readonly error: string };

export type ExtractedDecisionBlock = {
  /** 1-indexed position among ```decision blocks in the document. */
  readonly index: number;
  /** 1-indexed line number of the opening fence. */
  readonly line: number;
  /** Raw source inside the fence (without opening/closing fence lines). */
  readonly source: string;
};

export type DecisionValidationError = {
  /** 1-indexed position among ```decision blocks in the document. */
  readonly index: number;
  /** 1-indexed line number of the opening fence. */
  readonly line: number;
  /** Human-readable validation error message. */
  readonly error: string;
};

function normalizeOption(
  option: z.infer<typeof RawOptionSchema>,
): DecisionOption {
  return typeof option === "string"
    ? { value: option, label: option }
    : {
        value: option.value,
        label: option.label,
        description: option.description,
      };
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") return [];
    return inner.split(",").map((part) => String(parseScalar(part)));
  }
  const num = Number(trimmed);
  return /^-?\d+(?:\.\d+)?$/u.test(trimmed) && Number.isFinite(num)
    ? num
    : trimmed;
}

function splitKeyValue(line: string): [string, string] | null {
  const idx = line.indexOf(":");
  if (idx <= 0) return null;
  const key = line.slice(0, idx).trim();
  if (!/^[\w-]+$/u.test(key)) return null;
  return [key, line.slice(idx + 1).trim()];
}

type YamlParserState = {
  root: Map<string, unknown>;
  fields: Map<string, unknown>[];
  currentField: Map<string, unknown> | null;
  currentOptions: (string | Map<string, unknown>)[] | null;
  currentOptionObj: Map<string, unknown> | null;
};

function handleYamlOptionLine(
  state: YamlParserState,
  indent: number,
  content: string,
): void {
  if (state.currentOptions === null) return;
  if (content.startsWith("- ")) {
    const itemText = content.slice(2).trim();
    const kv = splitKeyValue(itemText);
    if (kv === null) {
      state.currentOptions.push(String(parseScalar(itemText)));
      state.currentOptionObj = null;
    } else {
      const obj = new Map<string, unknown>([[kv[0], parseScalar(kv[1])]]);
      state.currentOptions.push(obj);
      state.currentOptionObj = obj;
    }
    return;
  }
  if (indent >= 6 && state.currentOptionObj !== null) {
    const kv = splitKeyValue(content);
    if (kv !== null) state.currentOptionObj.set(kv[0], parseScalar(kv[1]));
  }
}

function handleYamlFieldLine(
  state: YamlParserState,
  indent: number,
  content: string,
): void {
  if (content.startsWith("- ") && indent <= 4) {
    const field = new Map<string, unknown>();
    const kv = splitKeyValue(content.slice(2).trim());
    if (kv !== null) field.set(kv[0], parseScalar(kv[1]));
    state.fields.push(field);
    state.currentField = field;
    state.currentOptions = null;
    state.currentOptionObj = null;
    return;
  }
  if (state.currentOptions !== null && indent >= 6) {
    handleYamlOptionLine(state, indent, content);
    return;
  }
  const kv = splitKeyValue(content);
  if (kv === null || state.currentField === null) return;
  const [key, value] = kv;
  if (key === "options" && value === "") {
    state.currentOptions = [];
    state.currentOptionObj = null;
    state.currentField.set("options", state.currentOptions);
    return;
  }
  state.currentOptions = null;
  state.currentOptionObj = null;
  state.currentField.set(key, parseScalar(value));
}

function serializeOptions(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  const serialized: unknown[] = [];
  for (const item of raw) {
    serialized.push(item instanceof Map ? Object.fromEntries(item) : item);
  }
  return serialized;
}

function parseSimpleYaml(source: string): Record<string, unknown> {
  const state: YamlParserState = {
    root: new Map<string, unknown>(),
    fields: [],
    currentField: null,
    currentOptions: null,
    currentOptionObj: null,
  };
  let inFields = false;

  for (const rawLine of source.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      const kv = splitKeyValue(trimmed);
      if (kv === null) continue;
      inFields = kv[0] === "fields";
      if (!inFields) state.root.set(kv[0], parseScalar(kv[1]));
      continue;
    }

    if (inFields) {
      handleYamlFieldLine(state, indent, trimmed);
    }
  }

  const serializedFields = state.fields.map((field) => {
    const out = new Map<string, unknown>(field);
    if (out.has("options")) {
      out.set("options", serializeOptions(out.get("options")));
    }
    return Object.fromEntries(out);
  });
  state.root.set("fields", serializedFields);
  return Object.fromEntries(state.root);
}

/**
 * Parses a fenced ```` ```decision ```` block written in either JSON or clean
 * YAML subset and validates it strictly against `DecisionSpec`.
 */
export function parseDecisionBlock(source: string): DecisionParseResult {
  const trimmed = source.trim();
  if (trimmed === "") {
    return { ok: false, error: "Empty decision block." };
  }
  let candidate: unknown;
  if (trimmed.startsWith("{")) {
    try {
      candidate = JSON.parse(trimmed);
    } catch (error) {
      return {
        ok: false,
        error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  } else {
    candidate = parseSimpleYaml(trimmed);
  }

  const parsed = RawDecisionSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues
        .map((issue) =>
          issue.path.length > 0
            ? `${issue.path.join(".")}: ${issue.message}`
            : issue.message,
        )
        .join("; "),
    };
  }

  return {
    ok: true,
    spec: {
      id: parsed.data.id,
      title: parsed.data.title,
      description: parsed.data.description,
      fields: parsed.data.fields.map((field) => ({
        name: field.name,
        label: field.label,
        type: field.type,
        required: field.required,
        options: (field.options ?? []).map((option) => normalizeOption(option)),
        placeholder: field.placeholder,
        hint: field.hint,
        defaultValue: field.default,
      })),
    },
  };
}
